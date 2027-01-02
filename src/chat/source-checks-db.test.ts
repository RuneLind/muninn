/**
 * The check of a chat answer against the wiki, from the turn to the marks on
 * the page (`src/test/checked-chat.ts`), and whose text it is given.
 *
 * Its own process: it mocks the embedding module.
 */
import { expect, test, mock } from "bun:test";
import type { Identity } from "../auth/introspect.ts";
import { __setAuthPolicyForTest } from "../auth/policy.ts";
import { processMessage, type ProcessMessageParams } from "../core/message-processor.ts";
import type { SourceCheckHook } from "../core/source-check.ts";
import * as checksDb from "../db/answer-source-checks.ts";
import { cleanupOldMessages } from "../db/chat-text-retention.ts";
import { getDb } from "../db/client.ts";
import { createConnector } from "../db/connectors.ts";
import { saveMessage } from "../db/messages.ts";
import { createThread, updateThreadConnector } from "../db/threads.ts";
import { ensureUser } from "../db/users.ts";
import { BOT, bot, conversation, openThread, plainThread, until, USER, type Page } from "../test/chat-page.ts";
import { answerRows, ask, chatApp, checks, checksOver, config, ended, events, hold, LOANS_SIGNS, model, notes, noteText, read, rows, SETTING, setupCheckedChat, shows, signs, states, steps, type ReadRow } from "../test/checked-chat.ts";
import { startSourceModel } from "../test/fake-source-model.ts";
import { LIBRARY, LOANS, LOANS_MARKS, pageLink, ROOMS, ROOMS_MARKS } from "../test/library-wiki.ts";
import { formatAnswerHtml, SOURCE_SLOT_HTML } from "../web/answer-html.ts";
import { ChatState, chatState } from "./state.ts";
import { chatWebSocket, wsDataFor } from "./ws.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupCheckedChat();

/** The check's own span in the trace, once it has ended. */
async function checkSpan(): Promise<{ trace_id: string; status: string }> {
  const span = async () => (await getDb()`SELECT trace_id, status FROM traces WHERE name = 'source_check' AND duration_ms IS NOT NULL`)[0];
  await until("the check's span has ended", async () => !!(await span()));
  return { ...(await span()) } as Awaited<ReturnType<typeof checkSpan>>;
}

test("an answer comes first, and then its marks: the events, the row, the page and the spoken words", async () => {
  const thread = await plainThread();
  // Without the memory readings, which would call the developer's own Haiku.
  const page = await openThread(thread.id, { storage: { "muninn-skip-extractions": "1" } });
  const release = hold("places", "words");
  page.send(LOANS.question);
  await shows(page, "running");
  // What is new on a line with this role is read out to somebody who cannot see it.
  expect(page.$(".msg-source-note")!.getAttribute("role")).toBe("status");
  // The turn is over and the answer readable while the check still waits for the model.
  expect(page.$("#chatStatus")!.textContent).toBe("");
  expect(signs(page)).toEqual(LOANS_SIGNS.map(() => ""));
  release();
  await shows(page, "done");

  expect(signs(page)).toEqual(LOANS_SIGNS);
  // The names stand on the buttons.
  expect(page.all(".src-slot").map((s) => s.querySelector("button")?.getAttribute("aria-label") ?? null)).toEqual([
    null,
    "Source 1: the page Loans at the library, section Loans",
    "Source 1: the page Loans at the library, section Loans",
    "Source 2: the page Loans at the library, section Loans, says only a part of this",
    "Does not match the page Loans at the library, section Late fees",
    "Found no source for this",
    "Source 3: the page Loans at the library, section Late fees",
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
  expect(await checkSpan()).toEqual({ trace_id: message!.trace_id, status: "ok" });
  // One read afterwards gives the same.
  expect((await read(thread.id)).at(-1)!.sourceCheck).toMatchObject({ state: "done", marks: LOANS_MARKS, claims: checks().at(-1)!.claims });
  // A card's place and words, as the page gets them.
  expect(checks().at(-1)!.claims?.[3]).toMatchObject({ place: { wiki: LIBRARY, relPath: "concepts/Loans.md", title: "Loans at the library", heading: "Loans", missing: ["ask for more time"] } });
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

test("a running check says which of its two steps it is at, live, on a read and in the panel, and never goes back", async () => {
  const thread = await plainThread();
  const page = await openThread(thread.id);
  const says = async (step: 1 | 2, on = page) => {
    await until(`step ${step} is shown`, () => !!noteText(on)?.includes(`step ${step} of 2`));
    expect(notes(on)).toEqual(["running"]);
    expect(on.$("#inspectorSources")!.textContent).toContain(`step ${step} of 2`);
  };
  const first = hold("places");
  await ask(LOANS.question, thread.id);
  await until("the first call is made", () => model.requests.some((r) => r.kind === "places"));
  await says(1);
  const second = hold("words");
  first();
  await until("the second call is made", () => model.requests.some((r) => r.kind === "words"));
  await says(2);
  const row = (await read(thread.id)).at(-1)!;
  expect(row.sourceCheck).toMatchObject({ state: "running", step: 2 });
  await says(2, await openThread(thread.id));
  // One that comes late, as from a connection that was slow.
  chatState.publishSourceCheck(await conversation(), { messageId: row.id, state: "running", step: 1 }, thread.id);
  await page.settled();
  await says(2);
  second();
  await shows(page, "done");
  expect(steps().slice(0, 2)).toEqual([1, 2]);
});

const activeTab = (page: Page) => page.$("#inspectorTabs .active")?.textContent;

test("the side column turns to the sources when the marks come, also in a thread that is opened later", async () => {
  const thread = await plainThread();
  const page = await openThread(thread.id);
  const release = hold("places");
  await ask(LOANS.question, thread.id);
  await shows(page, "running");
  expect(activeTab(page)).toBe("Details");
  release();
  await shows(page, "done");
  expect(activeTab(page)).toBe("Sources");
  expect(page.$("#inspectorDetailsTab")!.style.display).toBe("none");
  expect(activeTab(await openThread(thread.id))).toBe("Sources");
  // And back at the first press, also in a browser that gives a pressed button no focus.
  page.$('[data-ins-tab="details"]')!.click();
  expect(activeTab(page)).toBe("Details");
});

test("a reader who has used the side column keeps the tab when the marks come", async () => {
  const another = await plainThread("another");
  const thread = await plainThread();
  const uses: Record<string, (page: Page) => void> = {
    "picked the tab": (page) => {
      page.$('[data-ins-tab="sources"]')!.click();
      page.$('[data-ins-tab="details"]')!.click();
    },
    // Drawn anew by the press, so nothing in the column has the focus afterwards.
    "opened a server's row": (page) => {
      const row = page.$("[data-mcp-toggle]")!;
      row.click();
      expect(row.isConnected).toBe(false);
    },
    // Where a drawer opened with the keyboard puts it.
    "has the focus on the tab": (page) => page.$('[data-ins-tab="details"]')!.focus(),
    "had the focus in Details": (page) => {
      page.$("#insMcpRefresh")!.focus();
      page.box().focus();
    },
  };
  const release = hold("places");
  await ask(LOANS.question, thread.id);
  await until("the check runs", () => states().length === 1);
  const pages: [string, Page][] = [];
  for (const what of ["nothing", ...Object.keys(uses)]) pages.push([what, await openThread(thread.id)]);
  chatState.publishMcpStatus(BOT, [{ name: "library", displayName: "Library", status: "ok", toolCount: 1, tools: [{ name: "library_read", description: "Reads a page." }] }] as never);
  for (const [what, page] of pages) {
    await until("the server is listed", () => !!page.$("[data-mcp-toggle]"));
    uses[what]?.(page);
    expect([what, activeTab(page)]).toEqual([what, "Details"]);
  }
  release();
  for (const [, page] of pages) await shows(page, "done");
  expect(pages.map(([what, page]) => [what, activeTab(page)])).toEqual([["nothing", "Sources"], ...Object.keys(uses).map((what) => [what, "Details"])]);
  // In another thread the reader has not used it yet.
  const [, used] = pages[1]!;
  used.pickThread(another.id);
  await used.quiet();
  used.pickThread(thread.id);
  await until("the marks are drawn", () => activeTab(used) === "Sources");
});

test("the agents and the sources: a card that the reader uses stays, and the sources never take over from the agents", async () => {
  const thread = await plainThread();
  const run = { id: "run-1", threadId: thread.id, botName: BOT, userId: USER, status: "building", createdAt: 1, updatedAt: 2 };
  const handoffs = [{ id: "h1", runId: "run-1", peerName: "harbour-api", role: "build", status: "sent", createdAt: 1, updatedAt: 2 }];
  const agentsCome = async () => chatState.publishDevRun(await conversation(), run as never, handoffs as never);
  // Agents are shown on a thread that began with a research card.
  await saveMessage({ userId: USER, botName: BOT, role: "user", content: "<!-- research:jira --> The harbour", platform: "web", threadId: thread.id });
  const release = hold("places");
  await ask(LOANS.question, thread.id);
  await until("the check runs", () => states().length === 1);
  const agentsFirst = await openThread(thread.id);
  await agentsCome();
  await until("the agents are shown", () => !!activeTab(agentsFirst)?.startsWith("Agents"));
  release();
  await shows(agentsFirst, "done");
  expect(activeTab(agentsFirst)).toStartWith("Agents");

  const [reads, opens, idle] = [await openThread(thread.id), await openThread(thread.id), await openThread(thread.id)];
  expect([reads, opens, idle].map(activeTab)).toEqual(["Sources", "Sources", "Sources"]);
  reads.$(".src-slot button")!.click();
  opens.$("#inspectorSources .src-open")!.click();
  await agentsCome();
  await until("the agents are shown", () => !!activeTab(idle)?.startsWith("Agents"));
  expect([reads, opens].map(activeTab)).toEqual(["Sources", "Sources"]);
  opens.$(".src-back")!.click();
  expect([activeTab(opens), opens.$("#inspectorSources")!.style.display]).toEqual(["Sources", ""]);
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

test("the earlier question is a person's last one in the same thread, not the answer to it and never one from another thread", async () => {
  const one = await plainThread("one");
  await ask(LOANS.question, one.id);
  await ended();
  await ask(ROOMS.question, (await plainThread("two")).id);
  await ended(2);
  expect((await rows()).map((r) => [r.earlier_id, r.had_earlier])).toEqual([[null, false], [null, false]]);
  await ask(ROOMS.question, one.id);
  await ended(3);
  await ask(LOANS.question, one.id);
  await ended(4);
  const asked = await getDb()`SELECT id FROM messages WHERE role = 'user' AND thread_id = ${one.id} ORDER BY created_at`;
  expect((await rows()).slice(2).map((r) => [r.earlier_id, r.had_earlier])).toEqual([[asked[0]!.id, true], [asked[1]!.id, true]]);
});

/** A turn through `processMessage` itself, and what its caller is told and sent. */
async function turn(over: Partial<ProcessMessageParams> = {}, onUpdate: SourceCheckHook["onUpdate"] = () => {}) {
  const [said, told]: [string[], string[]] = [[], []];
  const result = await processMessage({
    text: LOANS.question, userId: USER, username: "Kari", platform: "web", botConfig: bot, config, skipExtractions: true,
    say: async (text) => void said.push(text),
    sourceCheck: { bot, onUpdate: (u) => { told.push(u.state); onUpdate(u); } },
    ...over,
  });
  await checksOver();
  return { result, said, told };
}

test("a turn in no thread: which question was the one before it is not known, so none is", async () => {
  await turn();
  const { told } = await turn({ text: ROOMS.question });
  expect(told).toEqual(["running", "running", "running", "done"]);
  expect((await rows()).map((r) => [r.earlier_id, r.had_earlier])).toEqual([[null, false], [null, false]]);
  // The model does get both in the history: that is not what the check goes by.
  expect(model.requests.filter((r) => r.kind === "answer").at(-1)!.prompt).toContain(LOANS.question);
});

test("an answer on another platform is not checked, and nobody is told of it", async () => {
  const { said, told } = await turn({ platform: "slack_dm" });
  expect([said.length, told]).toEqual([1, []]);
  expect(await rows()).toHaveLength(0);
});

test.each([["a person's question", {}, ["running", "running", "running", "done"]], ["a turn that is not checked", { turnInstruction: "Write a draft." }, ["none"]]])(
  "%s, and the caller fails on what it is told: the turn ends as ever, and the caller is told the rest", async (_what, over, states) => {
    const { result, said, told } = await turn(over, () => { throw new Error("the page is gone"); });
    expect([result?.responseText, said.length, told]).toEqual([LOANS.answer, 1, states]);
  });

test("the model fails the check: failed, with the reason in the row and no claims", async () => {
  model.fail = (r) => (r.kind === "places" ? 400 : undefined);
  const thread = await plainThread();
  const page = await openThread(thread.id);
  await ask(LOANS.question, thread.id);
  await shows(page, "failed");
  expect(await rows()).toMatchObject([{ state: "failed", reason: "first_call", claims: null }]);
  expect(signs(page).join("")).toBe("");
  expect((await checkSpan()).status).toBe("error");
});

test("the claims are cut from the text the page shows: a short sum the bot wrote as a formula is checked", async () => {
  model.rules = [{ ...ROOMS, answer: `$25 \\approx 26$ ${pageLink("Rooms")}` }];
  await ask(ROOMS.question, (await plainThread()).id);
  await ended();
  expect(states()).toEqual(["running", "done"]);
  expect((await rows())[0]!.claims).toMatchObject([{ text: "25 ≈ 26 Rooms" }]);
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
    expect([mine.checks(), theirs.checks()]).toEqual([4, 0]);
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
    const a = await chatApp(kari);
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
    expect(got.messages.at(-1)!.sourceCheck).toMatchObject({ state: "done", marks: LOANS_MARKS });
    expect(model.requests.map((r) => r.kind)).toEqual(["answer", "answer", "places", "words"]);
  } finally {
    __setAuthPolicyForTest(null);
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

// The rooms' answer has one claim that does not fit: that comes first, and then how much was checked.
const LINE = "1 claim does not match the page Checked against the wiki. What has no mark is not checked.";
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
  for (const page of [live, await openThread(thread.id)]) expect(noteText(page)).toBe(LINE);
});
