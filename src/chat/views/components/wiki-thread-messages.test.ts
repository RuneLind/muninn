import { describe, expect, test } from "bun:test";
import path from "node:path";
import { Window } from "happy-dom";
import { threadKindScript } from "./thread-manager.ts";
import { wikiThreadBarScript } from "./wiki-thread-bar.ts";
import { formatWebHtml } from "../../../web/web-format.ts";
import { EXPLAIN_QUESTION, STORED_EDIT_MARKER } from "../../../wiki/discuss-bounds.ts";
import { EARLIER_EDIT_NOTE } from "../../../dashboard/views/components/wiki-discuss-state.ts";

/**
 * How /chat draws a wiki thread's stored answer (Discuss v2 PR 4, fix round 2).
 * A turn that proposed an edit is stored with `STORED_EDIT_MARKER` in place of
 * its edit block, pointing to the page's Discuss tab. On an open wiki thread
 * that is right (the pane shows the edit card); a closed one has no Apply
 * anywhere, so /chat says what «Earlier discussions» says instead.
 *
 * Harness: the REAL `appendMessage` (with the header and label helpers next to
 * it) lifted out of `views/page.ts`, plus the real `threadKindScript()`, over a
 * happy-dom document of its own (no globals) and the server's own
 * `formatWebHtml`, which the browser bundle shares. Invented threads only.
 */

async function appendBlockSource(): Promise<string> {
  const src = await Bun.file(path.join(import.meta.dir, "..", "page.ts")).text();
  const start = src.indexOf("  function peerLabelForMessage(msg) {");
  const end = src.indexOf("  // Remove all intermediate messages");
  if (start === -1 || end === -1 || end <= start) throw new Error("chat page markers moved — update this extraction");
  return src.slice(start, end);
}

type FetchCall = { url: string; init?: { method?: string; body?: string } };
type HarnessOpts = { conversations?: Record<string, unknown>; activeConvId?: string | null; fetchAnswer?: (url: string) => { ok: boolean; status?: number; body: unknown } };

async function harness(threads: Record<string, unknown>[], activeThreadId: string, opts: HarnessOpts = {}) {
  const fetches: FetchCall[] = [];
  const authedFetch = (url: string, init?: FetchCall["init"]) => {
    fetches.push({ url, init });
    const a = opts.fetchAnswer ? opts.fetchAnswer(url) : { ok: false, status: 500, body: null };
    return Promise.resolve({ ok: a.ok, status: a.status ?? (a.ok ? 200 : 500), json: () => Promise.resolve(a.body) });
  };
  const win = new Window();
  const document = win.document;
  const chatMessages = document.createElement("div");
  document.body.appendChild(chatMessages);
  const bar = document.createElement("div");
  bar.id = "chatWikiBar";
  document.body.appendChild(bar);
  const body =
    "var document = ctx.document; var chatMessages = ctx.chatMessages; var threads = ctx.threads;" +
    "var formatWebHtml = ctx.formatWebHtml; var activeThreadId = ctx.activeThreadId;" +
    "var selectedBot = 'ivar'; var selectedUsername = 'Kari'; var bots = [];" +
    "var RESEARCH_MARKER = '<!-- research-card -->'; var isResearchThread = false; var devRun = null;" +
    "var pendingHandoffRoles = []; var pendingOrchestrate = false; var awaitingSpecReview = false;" +
    "var specGenerated = false; var specApproved = false; var researchIssueKey = null;" +
    "function sanitizeHtml(h){ return h; } function enhanceCodeTabs(){} function enhanceCodeBlocks(){}" +
    "function augmentIndexLinks(){} function augmentIssueLinks(){} function renderSlackMrkdwn(s){ return s; }" +
    "function avatarColor(){ return '#000'; } function formatTime(){ return ''; }" +
    "function escapeHtml(s){ return String(s); } function escapeAttr(s){ return String(s); }" +
    "function scrollToBottom(){} function attachFeedbackControls(){} function loadToolCallsFromTrace(){}" +
    "function peerDisplayName(n){ return n; }" +
    "var conversations = ctx.conversations; var activeConvId = ctx.activeConvId; var navigator = {};" +
    "var authedFetch = ctx.authedFetch;" +
    "function lookUpLinkedThread(){ return Promise.resolve(); } function selectThread(){} function renderThreadList(){}" +
    threadKindScript() +
    wikiThreadBarScript() +
    (await appendBlockSource()) +
    "return { appendMessage: appendMessage, renderWikiBar: renderWikiBar, applyWikiTurns: applyWikiTurns };";
  const made = new Function("ctx", body)({
    document,
    chatMessages,
    threads,
    formatWebHtml,
    activeThreadId,
    conversations: opts.conversations ?? {},
    activeConvId: opts.activeConvId ?? null,
    authedFetch,
  }) as {
    appendMessage: (msg: Record<string, unknown>, convType: string, isLive: boolean) => void;
    renderWikiBar: (threadId: string | null, page: Record<string, unknown> | null, fromRead: boolean) => void;
    applyWikiTurns: (threadId: string, msgs: Record<string, unknown>[]) => void;
  };
  return {
    made,
    chatMessages,
    bar,
    fetches,
    /** A stored assistant row as `GET /chat/conversations/:id/messages` sends it to a web conversation. */
    showStored(threadId: string, content: string): string {
      chatMessages.innerHTML = "";
      made.appendMessage({ id: "m1", sender: "bot", text: formatWebHtml(content), timestamp: 1, threadId }, "web", false);
      return chatMessages.querySelector(".msg-body")?.textContent ?? "";
    },
  };
}

const ANSWER = `The page says six; the timetable says seven.\n\n${STORED_EDIT_MARKER}\n\nRead: notes/harbour.md`;
const closedWiki = { id: "t-closed", name: "wiki: harbour", kind: "wiki", wiki: "harbour", relPath: "notes/harbour.md", closedAt: 5 };
const openWiki = { id: "t-open", name: "wiki: harbour", kind: "wiki", wiki: "harbour", relPath: "notes/harbour.md" };
const chat = { id: "t-chat", name: "main", kind: "chat" };
const NOTE_TEXT = "(This answer proposed an edit; an earlier discussion cannot apply it.)";

describe("/chat on a wiki thread whose turn proposed an edit", () => {
  test("a closed one says the earlier discussion cannot apply it, not to preview and apply it in the Discuss tab", async () => {
    expect(EARLIER_EDIT_NOTE).toContain("earlier discussion cannot apply it");
    const h = await harness([chat, closedWiki], closedWiki.id);
    const text = h.showStored(closedWiki.id, ANSWER);
    expect(text).not.toContain("preview and apply");
    expect(text).toContain(NOTE_TEXT);
    // The rest of the answer stays.
    expect(text).toContain("The page says six; the timetable says seven.");
    expect(text).toContain("Read: notes/harbour.md");
  });

  test("an open one keeps the pointer: the page's Discuss tab has the edit card", async () => {
    const h = await harness([chat, openWiki], openWiki.id);
    const text = h.showStored(openWiki.id, ANSWER);
    expect(text).toContain("(Proposed edit: preview and apply it in the page's Discuss tab.)");
    expect(text).not.toContain("earlier discussion cannot apply");
  });

  test("a chat thread's message is left as it is", async () => {
    const h = await harness([chat, closedWiki], chat.id);
    const text = h.showStored(chat.id, ANSWER);
    expect(text).toContain("(Proposed edit: preview and apply it in the page's Discuss tab.)");
  });
});

const PAGE = { wiki: "harbour", relPath: "notes/harbour.md", traceKey: null, title: "Harbour note" };
const PASSAGE = "The harbour opens at six.";
const explainTurn = { id: "11111111-1111-4111-8111-111111111111", question: EXPLAIN_QUESTION, passage: PASSAGE };
/** The stored text of an Explain turn's user message (threadUserMessage's shape). */
const STORED_EXPLAIN = `> ${PASSAGE}\n\n${EXPLAIN_QUESTION}`;

describe("/chat's page bar, Explain chip and Continue on a wiki thread (Discuss v3 P4)", () => {
  test("an Explain turn's user message is the chip, linking to the page at its card", async () => {
    const h = await harness([chat, openWiki], openWiki.id);
    h.made.renderWikiBar(openWiki.id, PAGE, false);
    h.made.appendMessage({ id: "u1", sender: "user", text: STORED_EXPLAIN, timestamp: 1, threadId: openWiki.id, turn: explainTurn }, "web", false);
    const chip = h.chatMessages.querySelector(".msg-user .chat-explain-chip");
    expect(chip?.textContent).toBe(`\u2728 Explain \u00b7 \u00ab${PASSAGE}\u00bb`);
    expect(chip?.getAttribute("href")).toBe(`/wiki?wiki=harbour&relPath=notes%2Fharbour.md&turn=${explainTurn.id}`);
    // The stored text is not shown beside it.
    expect(h.chatMessages.querySelector(".msg-user .msg-body")?.textContent).not.toContain(EXPLAIN_QUESTION);
  });

  test("the chip comes from the turn's fields, never the stored text: no turn or another question stays plain", async () => {
    const h = await harness([chat, openWiki], openWiki.id);
    h.made.renderWikiBar(openWiki.id, PAGE, false);
    h.made.appendMessage({ id: "u1", sender: "user", text: STORED_EXPLAIN, timestamp: 1, threadId: openWiki.id }, "web", false);
    h.made.appendMessage({ id: "u2", sender: "user", text: "Who owns it?", timestamp: 2, threadId: openWiki.id, turn: { ...explainTurn, id: "t2", question: "Who owns it?" } }, "web", false);
    expect(h.chatMessages.querySelectorAll(".chat-explain-chip").length).toBe(0);
    expect(h.chatMessages.querySelectorAll(".msg-user .msg-body")[0]?.textContent).toBe(STORED_EXPLAIN);
  });

  test("the bar names the page, its wiki and the way back; Start over only on a live thread, the closed one says what starts the next", async () => {
    const h = await harness([chat, openWiki, closedWiki], openWiki.id);
    h.made.renderWikiBar(openWiki.id, { ...PAGE, readOnly: false }, true);
    expect(h.bar.hidden).toBe(false);
    expect(h.bar.querySelector("[data-wiki-page-title]")?.textContent).toBe("Harbour note");
    expect(h.bar.querySelector(".chat-wiki-name")?.textContent).toBe("harbour");
    expect(h.bar.querySelector("[data-wiki-back]")?.getAttribute("href")).toBe("/wiki?wiki=harbour&relPath=notes%2Fharbour.md");
    expect(h.bar.querySelector("[data-wiki-start-over]")).not.toBeNull();
    expect(h.bar.querySelector("[data-wiki-closed]")).toBeNull();
    h.made.renderWikiBar(closedWiki.id, PAGE, false);
    expect(h.bar.querySelector("[data-wiki-start-over]")).toBeNull();
    expect(h.bar.querySelector("[data-wiki-closed]")?.textContent).toBe("Closed with Start over: the page's next question starts a new discussion.");
    expect(h.bar.querySelector("[data-wiki-back]")).not.toBeNull();
    // A chat thread hides it.
    h.made.renderWikiBar(chat.id, null, false);
    expect(h.bar.hidden).toBe(true);
  });

  test("Continue sits under the last answer, naming its turn; a live user bubble the read knows becomes its chip", async () => {
    const h = await harness([chat, openWiki], openWiki.id);
    h.made.renderWikiBar(openWiki.id, PAGE, false);
    h.made.appendMessage({ id: "u1", sender: "user", text: STORED_EXPLAIN, timestamp: 1, threadId: openWiki.id }, "web", true);
    h.made.appendMessage({ id: "b1", sender: "bot", text: "<p>It opens at six.</p>", timestamp: 2, threadId: openWiki.id }, "web", true);
    h.made.applyWikiTurns(openWiki.id, [{ id: "u1", sender: "user", turn: explainTurn, threadId: openWiki.id }, { id: "b1", sender: "bot" }]);
    const cont = h.chatMessages.querySelector(".chat-wiki-continue");
    expect(cont?.previousElementSibling?.classList.contains("msg-bot")).toBe(true);
    expect(cont?.querySelector("[data-chat-continue]")?.textContent).toBe("\u2318 Continue in Claude Code");
    expect(h.chatMessages.querySelector('.msg-user[data-user-message-id="u1"] .chat-explain-chip')).not.toBeNull();
    // Applied again (a later read): still one control.
    h.made.applyWikiTurns(openWiki.id, [{ id: "u1", sender: "user", turn: explainTurn, threadId: openWiki.id }, { id: "b1", sender: "bot" }]);
    expect(h.chatMessages.querySelectorAll(".chat-wiki-continue").length).toBe(1);
  });

  test("no turn in the read: no Continue", async () => {
    const h = await harness([chat, openWiki], openWiki.id);
    h.made.renderWikiBar(openWiki.id, PAGE, false);
    h.made.appendMessage({ id: "b1", sender: "bot", text: "<p>x</p>", timestamp: 2, threadId: openWiki.id }, "web", false);
    h.made.applyWikiTurns(openWiki.id, [{ id: "b1", sender: "bot" }]);
    expect(h.chatMessages.querySelector(".chat-wiki-continue")).toBeNull();
  });

  const tick = async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  };
  const posted = (h: { fetches: FetchCall[] }, suffix: string) => h.fetches.filter((f) => f.url.endsWith(suffix) && f.init?.method === "POST");

  test("Continue names the turn whose answer it sits under: a newer turn with no answer (failed, or still running) is not named", async () => {
    const h = await harness([chat, openWiki], openWiki.id, { fetchAnswer: () => ({ ok: true, body: { prompt: "P" } }) });
    h.made.renderWikiBar(openWiki.id, PAGE, false);
    const t1 = { id: "aaaaaaaa-1111-4111-8111-111111111111", question: "Q1", passage: null };
    const t2 = { id: "aaaaaaaa-2222-4222-8222-222222222222", question: "Q2", passage: null };
    const t3 = { id: "aaaaaaaa-3333-4333-8333-333333333333", question: "Q3", passage: null };
    const read = [
      { id: "u1", sender: "user", text: "Q1", timestamp: 1, threadId: openWiki.id, turn: t1 },
      { id: "b1", sender: "bot", text: "<p>ANSWER-1</p>", timestamp: 2, threadId: openWiki.id },
      { id: "u2", sender: "user", text: "Q2", timestamp: 3, threadId: openWiki.id, turn: t2 },
      { id: "b2", sender: "bot", text: "<p>ANSWER-2</p>", timestamp: 4, threadId: openWiki.id },
      // Turn 3 ended `error` with no answer stored (or is still running).
      { id: "u3", sender: "user", text: "Q3", timestamp: 5, threadId: openWiki.id, turn: t3 },
    ];
    for (const m of read) h.made.appendMessage(m, "web", false);
    h.made.applyWikiTurns(openWiki.id, read);
    const cont = h.chatMessages.querySelector(".chat-wiki-continue");
    expect(cont?.previousElementSibling?.textContent).toContain("ANSWER-2");
    (cont?.querySelector("[data-chat-continue]") as unknown as { click(): void }).click();
    await tick();
    const calls = posted(h, "/api/wiki/discuss/continue");
    expect(calls.length).toBe(1);
    expect(JSON.parse(calls[0]!.init!.body!)).toEqual({ turnId: t2.id });
  });

  test("Continue is not drawn when no turn has an answer yet", async () => {
    const h = await harness([chat, openWiki], openWiki.id);
    h.made.renderWikiBar(openWiki.id, PAGE, false);
    const read = [{ id: "u1", sender: "user", text: "Q1", timestamp: 1, threadId: openWiki.id, turn: { id: "t1", question: "Q1", passage: null } }];
    for (const m of read) h.made.appendMessage(m, "web", false);
    h.made.applyWikiTurns(openWiki.id, read);
    expect(h.chatMessages.querySelector(".chat-wiki-continue")).toBeNull();
  });

  test("Start over is not held back by a chat turn running on the conversation: the idle wiki thread closes", async () => {
    // A copy: closing it marks the thread object closed.
    const h = await harness([chat, { ...openWiki }], openWiki.id, {
      conversations: { c1: { status: "thinking" } },
      activeConvId: "c1",
      fetchAnswer: () => ({ ok: true, body: { closed: true } }),
    });
    h.made.renderWikiBar(openWiki.id, { ...PAGE, closedAt: null, turnRunning: false, readOnly: false }, true);
    (h.bar.querySelector("[data-wiki-start-over]") as unknown as { click(): void }).click();
    await tick();
    expect(posted(h, "/api/wiki/discuss/thread/close").length).toBe(1);
    expect(h.bar.querySelector("[data-wiki-bar-error]")?.textContent ?? "").toBe("");
  });

  test("Start over is refused while the wiki thread's own turn runs (from the read), with no close posted", async () => {
    const h = await harness([chat, openWiki], openWiki.id, { fetchAnswer: () => ({ ok: true, body: { closed: true } }) });
    h.made.renderWikiBar(openWiki.id, { ...PAGE, closedAt: null, turnRunning: true, readOnly: false }, true);
    (h.bar.querySelector("[data-wiki-start-over]") as unknown as { click(): void }).click();
    await tick();
    expect(posted(h, "/api/wiki/discuss/thread/close").length).toBe(0);
    expect(h.bar.querySelector("[data-wiki-bar-error]")?.textContent).toContain("still running");
  });
});

describe("/chat on a read-only wiki (fix round 1 batch 2, D)", () => {
  test("a read naming the wiki read-only draws no Start over and no Continue", async () => {
    const h = await harness([chat, openWiki], openWiki.id);
    h.made.renderWikiBar(openWiki.id, { ...PAGE, closedAt: null, turnRunning: false, readOnly: true }, true);
    expect(h.bar.querySelector("[data-wiki-page-title]")?.textContent).toBe("Harbour note");
    expect(h.bar.querySelector("[data-wiki-start-over]")).toBeNull();
    const read = [
      { id: "u1", sender: "user", text: "Q1", timestamp: 1, threadId: openWiki.id, turn: { id: "t1", question: "Q1", passage: null } },
      { id: "b1", sender: "bot", text: "<p>A1</p>", timestamp: 2, threadId: openWiki.id },
    ];
    for (const m of read) h.made.appendMessage(m, "web", false);
    h.made.applyWikiTurns(openWiki.id, read);
    expect(h.chatMessages.querySelector(".chat-wiki-continue")).toBeNull();
  });

  test("the same read on a writable wiki draws both", async () => {
    const h = await harness([chat, openWiki], openWiki.id);
    h.made.renderWikiBar(openWiki.id, { ...PAGE, closedAt: null, turnRunning: false, readOnly: false }, true);
    expect(h.bar.querySelector("[data-wiki-start-over]")).not.toBeNull();
    const read = [
      { id: "u1", sender: "user", text: "Q1", timestamp: 1, threadId: openWiki.id, turn: { id: "t1", question: "Q1", passage: null } },
      { id: "b1", sender: "bot", text: "<p>A1</p>", timestamp: 2, threadId: openWiki.id },
    ];
    for (const m of read) h.made.appendMessage(m, "web", false);
    h.made.applyWikiTurns(openWiki.id, read);
    expect(h.chatMessages.querySelector(".chat-wiki-continue")).not.toBeNull();
  });

  test("before the read answers, Start over is not offered (the wiki may be read-only)", async () => {
    const h = await harness([chat, openWiki], openWiki.id);
    h.made.renderWikiBar(openWiki.id, null, false);
    expect(h.bar.querySelector("[data-wiki-start-over]")).toBeNull();
  });

  test("a closed thread on a read-only wiki does not say the page's next question starts a new discussion", async () => {
    const h = await harness([chat, closedWiki], closedWiki.id);
    h.made.renderWikiBar(closedWiki.id, { ...PAGE, closedAt: 5, turnRunning: false, readOnly: true }, true);
    const note = h.bar.querySelector("[data-wiki-closed]")?.textContent ?? "";
    expect(note).not.toContain("next question starts a new discussion");
    expect(note).toContain("read-only");
  });
});

/** The real `loadThreadMessages` lifted out of `views/page.ts`. */
async function loadThreadSource(): Promise<string> {
  const src = await Bun.file(path.join(import.meta.dir, "..", "page.ts")).text();
  const start = src.indexOf("  // Load messages filtered by thread from DB");
  const end = src.indexOf("  function typePlatformLabel(type) {");
  if (start === -1 || end === -1 || end <= start) throw new Error("chat page markers moved — update this extraction");
  return src.slice(start, end);
}

/**
 * Two thread reads in flight, answered out of order (fix round 1 batch 2, E):
 * the real `loadThreadMessages`, the real bar and the real `appendMessage`, with
 * each read's response held until the test releases it.
 */
async function raceHarness(threads: Record<string, unknown>[]) {
  const pending = new Map<string, (body: unknown) => void>();
  const selected: string[] = [];
  const authedFetch = (url: string) => {
    const m = /[?&]thread=([^&]+)/.exec(url);
    if (!m || !url.startsWith("/chat/conversations/")) return Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve(null) });
    return new Promise((resolve) => {
      pending.set(decodeURIComponent(m[1]!), (body) => resolve({ ok: true, status: 200, json: () => Promise.resolve(body) }));
    });
  };
  const win = new Window();
  const document = win.document;
  const chatMessages = document.createElement("div");
  document.body.appendChild(chatMessages);
  const bar = document.createElement("div");
  bar.id = "chatWikiBar";
  document.body.appendChild(bar);
  const body =
    "var document = ctx.document; var chatMessages = ctx.chatMessages; var threads = ctx.threads;" +
    "var formatWebHtml = ctx.formatWebHtml; var activeThreadId = null;" +
    "var selectedBot = 'ivar'; var selectedUsername = 'Kari'; var bots = [];" +
    "var RESEARCH_MARKER = '<!-- research-card -->'; var isResearchThread = false; var devRun = null; var devRunEvents = {};" +
    "var pendingHandoffRoles = []; var pendingOrchestrate = false; var awaitingSpecReview = false;" +
    "var specGenerated = false; var specApproved = false; var researchIssueKey = null; var reportExists = false;" +
    "var streamingRawText = ''; var streamingRafPending = false; var activeToolContainer = null; var activeToolCount = 0;" +
    "var inspectorTab = 'details'; var inspectorUserPickedTab = false; var inspectorAgentsAutoFocused = false; var inspectorAgentsHasNew = false;" +
    "function sanitizeHtml(h){ return h; } function enhanceCodeTabs(){} function enhanceCodeBlocks(){}" +
    "function augmentIndexLinks(){} function augmentIssueLinks(){} function renderSlackMrkdwn(s){ return s; }" +
    "function avatarColor(){ return '#000'; } function formatTime(){ return ''; }" +
    "function escapeHtml(s){ return String(s); } function escapeAttr(s){ return String(s); }" +
    "function scrollToBottom(){} function attachFeedbackControls(){} function loadToolCallsFromTrace(){}" +
    "function peerDisplayName(n){ return n; } function closeJiraEntry(){} function resetJiraCards(){} function refreshJiraCards(){}" +
    "function fetchDevRun(){} function renderRunAffordance(){}" +
    "var conversations = { c1: { type: 'web', messages: [] } }; var activeConvId = 'c1'; var navigator = {};" +
    "var authedFetch = ctx.authedFetch;" +
    "function lookUpLinkedThread(){ return Promise.resolve(); } function renderThreadList(){}" +
    "function selectThread(id){ ctx.selected.push(id); activeThreadId = id; }" +
    threadKindScript() +
    wikiThreadBarScript() +
    (await appendBlockSource()) +
    (await loadThreadSource()) +
    "return { load: loadThreadMessages, active: function(){ return activeThreadId; } };";
  const made = new Function("ctx", body)({ document, chatMessages, threads, formatWebHtml, authedFetch, selected }) as {
    load: (threadId: string) => Promise<void>;
    active: () => string | null;
  };
  return { made, chatMessages, bar, selected, pending };
}

describe("a thread read that answers after the user has moved on (fix round 1 batch 2, E)", () => {
  const wikiA = { id: "t-a", name: "wiki: harbour", kind: "wiki", wiki: "harbour", relPath: "notes/harbour.md" };
  const wikiB = { id: "t-b", name: "wiki: ferry", kind: "wiki", wiki: "harbour", relPath: "notes/ferry.md" };
  const pageOf = (relPath: string, title: string, closedAt: number | null = null) => ({ wiki: "harbour", relPath, traceKey: null, title, closedAt, turnRunning: false, readOnly: false });
  const readOf = (threadId: string, text: string, page: unknown) => ({
    messages: [{ id: threadId + "-b1", sender: "bot", text: `<p>${text}</p>`, timestamp: 1, threadId }],
    wikiPage: page,
  });
  const settle = async () => {
    for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
  };

  test("A's late read draws neither A's bar nor A's messages over B", async () => {
    const h = await raceHarness([{ ...wikiA }, { ...wikiB }]);
    const a = h.made.load(wikiA.id);
    const b = h.made.load(wikiB.id);
    await settle();
    h.pending.get(wikiB.id)!(readOf(wikiB.id, "FERRY-ANSWER", pageOf(wikiB.relPath, "Ferry note")));
    await b;
    expect(h.bar.querySelector("[data-wiki-page-title]")?.textContent).toBe("Ferry note");
    h.pending.get(wikiA.id)!(readOf(wikiA.id, "HARBOUR-ANSWER", pageOf(wikiA.relPath, "Harbour note")));
    await a;
    await settle();
    expect(h.made.active()).toBe(wikiB.id);
    expect(h.bar.querySelector("[data-wiki-page-title]")?.textContent).toBe("Ferry note");
    expect(h.chatMessages.textContent).toContain("FERRY-ANSWER");
    expect(h.chatMessages.textContent).not.toContain("HARBOUR-ANSWER");
  });

  test("A's late read saying A was closed elsewhere marks A closed but does not switch back to it", async () => {
    const threadA = { ...wikiA } as Record<string, unknown>;
    const h = await raceHarness([threadA, { ...wikiB }]);
    const a = h.made.load(wikiA.id);
    const b = h.made.load(wikiB.id);
    await settle();
    h.pending.get(wikiB.id)!(readOf(wikiB.id, "FERRY-ANSWER", pageOf(wikiB.relPath, "Ferry note")));
    await b;
    h.pending.get(wikiA.id)!(readOf(wikiA.id, "HARBOUR-ANSWER", pageOf(wikiA.relPath, "Harbour note", 1234)));
    await a;
    await settle();
    expect(h.selected).toEqual([]);
    expect(h.made.active()).toBe(wikiB.id);
    expect(h.bar.querySelector("[data-wiki-page-title]")?.textContent).toBe("Ferry note");
    expect(threadA.closedAt).toBe(1234);
  });
});
