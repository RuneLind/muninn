import { describe, expect, test } from "bun:test";
import { renderChatPage } from "../page.ts";
import { Window } from "happy-dom";
import { threadKindScript, threadManagerScript } from "./thread-manager.ts";
import { CHAT_WIKI_CLOSED_MODEL_TEXT, CHAT_WIKI_CLOSED_READONLY_TEXT, wikiThreadBarScript } from "./wiki-thread-bar.ts";
import { chatNoticeScript } from "./chat-notice-ui.ts";
import { threadReadMergeScript } from "./thread-read-merge.ts";
import { formatWebHtml } from "../../../web/web-format.ts";
import { EXPLAIN_QUESTION, STORED_EDIT_MARKER, STORED_EDIT_MARKERS } from "../../../wiki/discuss-bounds.ts";
import { EARLIER_EDIT_NOTE } from "../../../dashboard/views/components/wiki-discuss-state.ts";

/**
 * How /chat draws a wiki thread's stored answer (Discuss v2 PR 4, fix round 2).
 * A turn that proposed an edit is stored with `STORED_EDIT_MARKER` in place of
 * its edit block, pointing to the edit's card on the page. On an open wiki
 * thread that is right; a closed one has no Apply anywhere, so /chat says the
 * earlier discussion cannot apply it. An answer stored before Discuss v3 P6
 * carries the retired marker that named the pane's Discuss tab: every known
 * marker matches (`STORED_EDIT_MARKERS`), and an open thread shows the
 * current one in its place.
 *
 * Harness: the REAL `appendMessage` (with the header and label helpers next to
 * it) lifted out of `views/page.ts`, plus the real `threadKindScript()`, over a
 * happy-dom document of its own (no globals) and the server's own
 * `formatWebHtml`, which the browser bundle shares. Invented threads only.
 */

async function appendBlockSource(): Promise<string> {
  const src = await renderChatPage();
  const start = src.indexOf("  function peerLabelForMessage(msg) {");
  const end = src.indexOf("  function scrollToBottom() {");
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
    "var chatInput = ctx.document.createElement('textarea');" +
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
    "var authedFetch = ctx.authedFetch; var threadReadGen = 0;" +
    "function lookUpLinkedThread(){ return Promise.resolve(); } function selectThread(){} function renderThreadList(){}" +
    threadKindScript() +
    wikiThreadBarScript() +
    (await appendBlockSource()) +
    "return { appendMessage: appendMessage, renderWikiBar: renderWikiBar, applyWikiTurns: applyWikiTurns," +
    " noteWikiLiveMessage: noteWikiLiveMessage, refreshWikiTurns: refreshWikiTurns };";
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
    noteWikiLiveMessage: (threadId: string, sender: string) => void;
    refreshWikiTurns: (threadId: string) => Promise<void>;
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

const answerWith = (marker: string) => `The page says six; the timetable says seven.\n\n${marker}\n\nRead: notes/harbour.md`;
const ANSWER = answerWith(STORED_EDIT_MARKER);
/** The marker every answer stored before Discuss v3 P6 carries. */
const OLD_MARKER = "_(Proposed edit: preview and apply it in the page's Discuss tab.)_";
const closedWiki = { id: "t-closed", name: "wiki: harbour", kind: "wiki", wiki: "harbour", relPath: "notes/harbour.md", closedAt: 5 };
const openWiki = { id: "t-open", name: "wiki: harbour", kind: "wiki", wiki: "harbour", relPath: "notes/harbour.md" };
const chat = { id: "t-chat", name: "main", kind: "chat" };
const NOTE_TEXT = "(This answer proposed an edit; an earlier discussion cannot apply it.)";

const PAGE = { wiki: "harbour", relPath: "notes/harbour.md", traceKey: null, title: "Harbour note" };
const PASSAGE = "The harbour opens at six.";
const explainTurn = { id: "11111111-1111-4111-8111-111111111111", question: EXPLAIN_QUESTION, passage: PASSAGE };
/** The stored text of an Explain turn's user message (threadUserMessage's shape). */
const STORED_EXPLAIN = `> ${PASSAGE}\n\n${EXPLAIN_QUESTION}`;

describe("/chat's page bar, Explain chip and Continue on a wiki thread (Discuss v3 P4)", () => {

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

/** The real `loadThreadMessages` lifted out of `views/page.ts`. */
async function loadThreadSource(): Promise<string> {
  const src = await renderChatPage();
  const start = src.indexOf("  // Load messages filtered by thread from DB");
  const end = src.indexOf("  function typePlatformLabel(type) {");
  if (start === -1 || end === -1 || end <= start) throw new Error("chat page markers moved — update this extraction");
  return src.slice(start, end);
}

/**
 * Two thread reads in flight, answered out of order (fix round 1 batch 2, E):
 * the real `loadThreadMessages`, the real bar and the real `appendMessage`, with
 * each read's response held until the test releases it (`answer`), fails it
 * (`fail`: the fetch rejects) or hands back a response of its own (`answerRaw`:
 * a 502 HTML page). `realSelect` loads the real thread manager (its
 * `selectThread`, the box's placeholder) in place of the recording stub.
 */
type Held = { resolve: (r: unknown) => void; reject: (e: unknown) => void };
async function raceHarness(threads: Record<string, unknown>[], opts: { realSelect?: boolean } = {}) {
  const pending = new Map<string, Held[]>();
  const selected: string[] = [];
  const fetches: FetchCall[] = [];
  const authedFetch = (url: string, init?: FetchCall["init"]) => {
    fetches.push({ url, init });
    // The page's closed threads, for the bar's «Earlier discussions».
    if (url.includes("closed=1")) return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ closed: [{ id: "t-old", closedAt: 1 }], closedTotal: 1 }) });
    if (url === "/api/wiki/discuss/thread/close" && init?.method === "POST") {
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ closed: true }) });
    }
    // A thread look-up by id (lookUpLinkedThread), held under `lookup:<id>`.
    const look = /^\/chat\/threads\/([^/?]+)$/.exec(url);
    if (look) {
      return new Promise((resolve, reject) => {
        const key = "lookup:" + decodeURIComponent(look[1]!);
        pending.set(key, [...(pending.get(key) ?? []), { resolve, reject }]);
      });
    }
    const m = /[?&]thread=([^&]+)/.exec(url);
    if (!m || !url.startsWith("/chat/conversations/")) return Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve(null) });
    return new Promise((resolve, reject) => {
      const id = decodeURIComponent(m[1]!);
      pending.set(id, [...(pending.get(id) ?? []), { resolve, reject }]);
    });
  };
  /** The `which`-th read still held for the thread, taken off the queue. */
  const take = (threadId: string, which = 0): Held => {
    const q = pending.get(threadId) ?? [];
    const h = q[which];
    if (!h) throw new Error(`no read held for ${threadId} at ${which}`);
    q.splice(which, 1);
    return h;
  };
  const win = new Window();
  const document = win.document;
  document.body.innerHTML =
    '<div id="threadModalBackdrop"></div><input id="threadModalName"><input id="threadModalDesc"><select id="threadModalConnector"></select>' +
    '<div id="threadConnectorHint"></div><button id="threadModalCancel"></button><button id="threadModalSave"></button>' +
    '<button id="autoRespondPill"></button><div id="chatDescription"></div><button id="newThreadBtn"></button><button id="threadModalClose"></button>';
  const chatMessages = document.createElement("div");
  document.body.appendChild(chatMessages);
  const bar = document.createElement("div");
  bar.id = "chatWikiBar";
  document.body.appendChild(bar);
  const chatInput = document.createElement("textarea");
  const chatSend = document.createElement("button");
  const chatHeader = document.createElement("div");
  chatHeader.innerHTML = '<span class="chat-title"></span>';
  const threadList = document.createElement("div");
  document.body.append(chatInput, chatSend, chatHeader, threadList);
  const body =
    "var document = ctx.document; var chatMessages = ctx.chatMessages; var threads = ctx.threads;" +
    "var chatInput = ctx.chatInput; var chatSend = ctx.chatSend; var chatHeader = ctx.chatHeader; var threadList = ctx.threadList;" +
    "var formatWebHtml = ctx.formatWebHtml; var activeThreadId = null;" +
    "var selectedBot = 'ivar'; var selectedUserId = 'u1'; var selectedUsername = 'Kari'; var bots = [];" +
    "var RESEARCH_MARKER = '<!-- research-card -->'; var isResearchThread = false; var devRun = null; var devRunEvents = {};" +
    "var pendingHandoffRoles = []; var pendingOrchestrate = false; var awaitingSpecReview = false;" +
    "var specGenerated = false; var specApproved = false; var researchIssueKey = null; var reportExists = false;" +
    "var TURN_BLOCKS = '.msg-streaming'; function turnBlocks(){ return []; } function runningTurns(){ return {}; } function showRunningText(){}" +
    "var liveSnapshot = {}; var lastResponseMeta = {}; function renderLiveSnapshot(){}" +
    "var inspectorTab = 'details'; var inspectorUserPickedTab = false; var inspectorUsed = false; var inspectorAgentsAutoFocused = false; var inspectorAgentsHasNew = false;" +
    "function sanitizeHtml(h){ return h; } function enhanceCodeTabs(){} function enhanceCodeBlocks(){}" +
    "function augmentIndexLinks(){} function augmentIssueLinks(){} function renderSlackMrkdwn(s){ return s; }" +
    "function avatarColor(){ return '#000'; } function formatTime(){ return ''; } function timeAgo(){ return ''; }" +
    "function escapeHtml(s){ return String(s); } function escapeAttr(s){ return String(s); }" +
    "function scrollToBottom(){} function attachFeedbackControls(){} function loadToolCallsFromTrace(){}" +
    "function messagesArrived(){} function returnKeptSends(){} function closeJiraEntry(){} function resetJiraCards(){} function refreshJiraCards(){} function clearInputRefusal(){}" +
    "function fetchDevRun(){} function renderRunAffordance(){} function updateInspector(){} function syncConnectorDropdown(){}" +
    "function stampModel(){} function drawSourceCheck(){} function endTurnView(){} function setChatStatusText(){} function threadStatusOf(){ return ''; } function showThreadStatus(){}" +
    "var sourcePanel = { left: function(){}, renew: function(){} }; function keepPlace(change){ change(); } function showChatTransientError(){} function keepUnsentNotice(){} var catchUpErrorShown = false; function remakeConversation(){ return Promise.resolve(null); }" +
    threadReadMergeScript() +
    "var conversations = { c1: { type: 'web', messages: [] }, c2: { type: 'web', messages: [] } }; var activeConvId = 'c1'; var navigator = {};" +
    "var authedFetch = ctx.authedFetch;" +
    (opts.realSelect
      ? threadManagerScript()
      : "function peerDisplayName(n){ return n; } function lookUpLinkedThread(){ return Promise.resolve(); } function renderThreadList(){}" +
        "function selectThread(id){ ctx.selected.push(id); activeThreadId = id; }" +
        threadKindScript()) +
    wikiThreadBarScript() +
    chatNoticeScript() +
    (await appendBlockSource()) +
    (await loadThreadSource()) +
    "return { load: loadThreadMessages, active: function(){ return activeThreadId; }, select: selectThread," +
    " noteLive: noteWikiLiveMessage, refresh: refreshWikiTurns," +
    // A move that starts no read: the bot/user switch's reset (clearChat's placeholder), or a conversation change.
    " moveTo: function(convId, threadId){ activeConvId = convId; activeThreadId = threadId; chatMessages.innerHTML = '<div class=\"empty-state\">Select a thread from the sidebar</div>'; }," +
    " setConv: function(convId){ activeConvId = convId; }," +
    " lookUp: lookUpLinkedThread, find: findThread, pickGen: function(){ return threadPickGen; }," +
    " renderWikiBar: renderWikiBar, closedHere: wikiThreadClosedHere };";
  const made = new Function("ctx", body)({ document, chatMessages, threads, formatWebHtml, authedFetch, selected, chatInput, chatSend, chatHeader, threadList }) as {
    load: (threadId: string) => Promise<void>;
    active: () => string | null;
    select: (threadId: string) => void;
    noteLive: (threadId: string, sender: string) => void;
    refresh: (threadId: string) => Promise<void>;
    moveTo: (convId: string, threadId: string | null) => void;
    setConv: (convId: string) => void;
    lookUp: (threadId: string) => Promise<void>;
    find: (threadId: string) => unknown;
    pickGen: () => number;
    renderWikiBar: (threadId: string, page: Record<string, unknown> | null, fromRead: boolean) => void;
    closedHere: (threadId: string, closedAt: number | null) => void;
  };
  return {
    made,
    chatMessages,
    bar,
    chatInput,
    selected,
    fetches,
    held: (threadId: string) => (pending.get(threadId) ?? []).length,
    answer: (threadId: string, body: unknown, which = 0) => take(threadId, which).resolve({ ok: true, status: 200, json: () => Promise.resolve(body) }),
    answerRaw: (threadId: string, res: unknown, which = 0) => take(threadId, which).resolve(res),
    fail: (threadId: string, err: unknown, which = 0) => take(threadId, which).reject(err),
  };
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
    h.answer(wikiB.id, readOf(wikiB.id, "FERRY-ANSWER", pageOf(wikiB.relPath, "Ferry note")));
    await b;
    expect(h.bar.querySelector("[data-wiki-page-title]")?.textContent).toBe("Ferry note");
    h.answer(wikiA.id, readOf(wikiA.id, "HARBOUR-ANSWER", pageOf(wikiA.relPath, "Harbour note")));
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
    h.answer(wikiB.id, readOf(wikiB.id, "FERRY-ANSWER", pageOf(wikiB.relPath, "Ferry note")));
    await b;
    h.answer(wikiA.id, readOf(wikiA.id, "HARBOUR-ANSWER", pageOf(wikiA.relPath, "Harbour note", 1234)));
    await a;
    await settle();
    expect(h.selected).toEqual([]);
    expect(h.made.active()).toBe(wikiB.id);
    expect(h.bar.querySelector("[data-wiki-page-title]")?.textContent).toBe("Ferry note");
    expect(threadA.closedAt).toBe(1234);
  });
});

const D14 = "next question starts a new discussion";
const settleAll = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
};
const closePosts = (h: { fetches: FetchCall[] }) => h.fetches.filter((f) => f.url.endsWith("/api/wiki/discuss/thread/close") && f.init?.method === "POST");

describe("a turn the read calls running that has since ended (fix round 2, finding 1)", () => {
  const livePage = (turnRunning: boolean) => ({ ...PAGE, closedAt: null, turnRunning, readOnly: false });

  test("a stale read landing after the live answer is corrected by the re-read the answer triggers: Start over posts the close", async () => {
    const h = await harness([chat, { ...openWiki }], openWiki.id, {
      conversations: { c1: { type: "web" } },
      activeConvId: "c1",
      fetchAnswer: (url) =>
        url.startsWith("/chat/conversations/")
          ? { ok: true, body: { messages: [], wikiPage: livePage(false) } }
          : { ok: true, body: { closed: true } },
    });
    // The live answer ends the turn; then the read sent before it lands, saying the turn runs.
    h.made.noteWikiLiveMessage(openWiki.id, "bot");
    h.made.renderWikiBar(openWiki.id, livePage(true), true);
    // The answer's re-read (refreshWikiTurns) answers: no turn runs.
    await h.made.refreshWikiTurns(openWiki.id);
    (h.bar.querySelector("[data-wiki-start-over]") as unknown as { click(): void }).click();
    await settleAll();
    expect(closePosts(h).length).toBe(1);
    expect(h.bar.querySelector("[data-wiki-bar-error]")?.textContent ?? "").toBe("");
  });

  test("the thread read sent before the live answer, landing after the re-read, does not set the turn running again", async () => {
    const h = await raceHarness([{ ...openWiki }]);
    const load = h.made.load(openWiki.id);
    await settleAll();
    // The live answer arrives while the read is out; page.ts re-reads on it.
    h.made.noteLive(openWiki.id, "bot");
    const refresh = h.made.refresh(openWiki.id);
    await settleAll();
    expect(h.held(openWiki.id)).toBe(2);
    // The re-read answers first (no turn runs), then the older read (computed mid-turn).
    h.answer(openWiki.id, { messages: [], wikiPage: livePage(false) }, 1);
    await refresh;
    h.answer(openWiki.id, { messages: [], wikiPage: livePage(true) }, 0);
    await load;
    await settleAll();
    (h.bar.querySelector("[data-wiki-start-over]") as unknown as { click(): void }).click();
    await settleAll();
    expect(closePosts(h).length).toBe(1);
  });
});

describe("a late thread read that fails after the user has moved on (fix round 2, finding 2)", () => {
  const wikiA = { id: "t-a", name: "wiki: harbour", kind: "wiki", wiki: "harbour", relPath: "notes/harbour.md" };
  const wikiB = { id: "t-b", name: "wiki: ferry", kind: "wiki", wiki: "harbour", relPath: "notes/ferry.md" };
  const readB = {
    messages: [{ id: "t-b-b1", sender: "bot", text: "<p>FERRY-ANSWER</p>", timestamp: 1, threadId: wikiB.id }],
    wikiPage: { wiki: "harbour", relPath: wikiB.relPath, traceKey: null, title: "Ferry note", closedAt: null, turnRunning: false, readOnly: false },
  };
  const drawBThenFailA = async (failA: (h: Awaited<ReturnType<typeof raceHarness>>) => void) => {
    const h = await raceHarness([{ ...wikiA }, { ...wikiB }]);
    const a = h.made.load(wikiA.id);
    const b = h.made.load(wikiB.id);
    await settleAll();
    h.answer(wikiB.id, readB);
    await b;
    expect(h.chatMessages.textContent).toContain("FERRY-ANSWER");
    failA(h);
    await a;
    await settleAll();
    return h;
  };

  test("A's read rejecting after B drew leaves B's messages and bar", async () => {
    const h = await drawBThenFailA((h) => h.fail(wikiA.id, new TypeError("Failed to fetch")));
    expect(h.made.active()).toBe(wikiB.id);
    expect(h.chatMessages.textContent).toContain("FERRY-ANSWER");
    expect(h.chatMessages.textContent).not.toContain("Failed to load messages");
    expect(h.bar.querySelector("[data-wiki-page-title]")?.textContent).toBe("Ferry note");
  });

  test("A's read answering a non-JSON body (a 502 page) after B drew leaves B's messages", async () => {
    const h = await drawBThenFailA((h) =>
      h.answerRaw(wikiA.id, { ok: false, status: 502, json: () => Promise.reject(new SyntaxError("Unexpected token '<'")) }),
    );
    expect(h.chatMessages.textContent).toContain("FERRY-ANSWER");
    expect(h.chatMessages.textContent).not.toContain("Failed to load messages");
  });
});

/**
 * Class check (fix round 3): a late thread read acts on the page only when it
 * is the newest read a view started AND its thread and conversation are still
 * the active ones. Every cell of {read: newest, stale} × {outcome} × {where the
 * user is when it lands}; each cell says what the judged read leaves: a draw,
 * the failure note, or nothing (the page exactly as it was before it landed).
 */
type Race = Awaited<ReturnType<typeof raceHarness>>;
const OUTCOMES = ["success", "rejected fetch", "non-JSON body (502 HTML)", "non-ok JSON"] as const;
const WHERES = ["same thread never left", "same thread revisited (A→B→A)", "other thread", "other conversation"] as const;
type Outcome = (typeof OUTCOMES)[number];
type Where = (typeof WHERES)[number];
type Freshness = "newest" | "stale";

/** What each cell must leave; the table in PR #917's body lists the same. */
export function expectedEffect(read: Freshness, outcome: Outcome, where: Where): "draw" | "failure note" | "nothing" {
  if (read === "stale") return "nothing";
  if (where === "other thread" || where === "other conversation") return "nothing";
  return outcome === "success" ? "draw" : "failure note";
}

describe("class check (round 3): only the newest read a view started acts on that view", () => {
  const wikiA = { id: "t-a", name: "wiki: harbour", kind: "wiki", wiki: "harbour", relPath: "notes/harbour.md" };
  const wikiB = { id: "t-b", name: "wiki: ferry", kind: "wiki", wiki: "harbour", relPath: "notes/ferry.md" };
  const pageOf = (relPath: string, title: string, closedAt: number | null = null) => ({ wiki: "harbour", relPath, traceKey: null, title, closedAt, turnRunning: false, readOnly: false });
  const readOf = (threadId: string, text: string, page: unknown) => ({
    messages: [{ id: threadId + "-" + text, sender: "bot", text: `<p>${text}</p>`, timestamp: 1, threadId }],
    wikiPage: page,
  });
  const A_PAGE = pageOf(wikiA.relPath, "Harbour note");

  /** Starts the judged read and puts the user where the cell says; returns the judged read's index in A's queue. */
  const place = async (h: Race, read: Freshness, where: Where): Promise<number> => {
    if (read === "newest") {
      if (where === "same thread never left") {
        h.made.load(wikiA.id);
        await settleAll();
        return 0;
      }
      if (where === "same thread revisited (A→B→A)") {
        h.made.load(wikiA.id);
        h.made.load(wikiB.id);
        await settleAll();
        h.answer(wikiB.id, readOf(wikiB.id, "FERRY-ANSWER", pageOf(wikiB.relPath, "Ferry note")));
        await settleAll();
        h.made.load(wikiA.id);
        await settleAll();
        return 1; // the revisit's read; the first A read is still out at 0
      }
      h.made.load(wikiA.id);
      await settleAll();
      // A move that starts no read: re-clicking the bot pill resets the thread
      // (other thread); a conversation change keeping the same thread id is the
      // case only the conversation half of the guard refuses (no path reaches it today).
      if (where === "other thread") h.made.moveTo("c1", null);
      else h.made.moveTo("c2", wikiA.id);
      return 0;
    }
    if (where === "same thread never left") {
      h.made.load(wikiA.id);
      h.made.load(wikiA.id);
      await settleAll();
      h.answer(wikiA.id, readOf(wikiA.id, "NEWER-ANSWER", A_PAGE), 1);
      await settleAll();
      return 0;
    }
    if (where === "same thread revisited (A→B→A)") {
      h.made.load(wikiA.id);
      h.made.load(wikiB.id);
      await settleAll();
      h.answer(wikiB.id, readOf(wikiB.id, "FERRY-ANSWER", pageOf(wikiB.relPath, "Ferry note")));
      await settleAll();
      h.made.load(wikiA.id);
      await settleAll();
      h.answer(wikiA.id, readOf(wikiA.id, "NEWER-ANSWER", A_PAGE), 1);
      await settleAll();
      return 0;
    }
    h.made.load(wikiA.id);
    await settleAll();
    if (where === "other conversation") h.made.setConv("c2");
    h.made.load(wikiB.id);
    await settleAll();
    h.answer(wikiB.id, readOf(wikiB.id, "FERRY-ANSWER", pageOf(wikiB.relPath, "Ferry note")));
    await settleAll();
    return 0;
  };

  const land = (h: Race, outcome: Outcome, which: number, page: unknown = A_PAGE) => {
    if (outcome === "success") h.answer(wikiA.id, readOf(wikiA.id, "JUDGED-ANSWER", page), which);
    else if (outcome === "rejected fetch") h.fail(wikiA.id, new TypeError("Failed to fetch"), which);
    else if (outcome === "non-JSON body (502 HTML)") h.answerRaw(wikiA.id, { ok: false, status: 502, json: () => Promise.reject(new SyntaxError("Unexpected token '<'")) }, which);
    else h.answerRaw(wikiA.id, { ok: false, status: 404, json: () => Promise.resolve({ error: "Conversation not found" }) }, which);
  };

  for (const read of ["newest", "stale"] as const) {
    for (const outcome of OUTCOMES) {
      for (const where of WHERES) {
        const effect = expectedEffect(read, outcome, where);
        test(`${read} read · ${outcome} · ${where} → ${effect}`, async () => {
          const h = await raceHarness([{ ...wikiA }, { ...wikiB }]);
          const which = await place(h, read, where);
          const activeBefore = h.made.active();
          const msgsBefore = h.chatMessages.innerHTML;
          const barBefore = h.bar.innerHTML;
          land(h, outcome, which);
          await settleAll();
          expect(h.made.active()).toBe(activeBefore);
          if (effect === "nothing") {
            expect(h.chatMessages.innerHTML).toBe(msgsBefore);
            expect(h.bar.innerHTML).toBe(barBefore);
          } else if (effect === "draw") {
            expect(h.chatMessages.textContent).toContain("JUDGED-ANSWER");
            expect(h.bar.querySelector("[data-wiki-page-title]")?.textContent).toBe("Harbour note");
          } else {
            expect(h.chatMessages.textContent).toContain("Failed to load messages");
            expect(h.chatMessages.textContent).not.toContain("JUDGED-ANSWER");
          }
          expect(h.selected).toEqual([]);
        });
      }
    }
  }
});

describe("class check (round 3): the re-read after a live answer acts only while no newer read has started", () => {
  const t1 = { id: "aaaaaaaa-1111-4111-8111-111111111111", question: "Q1", passage: null };
  const t2 = { id: "aaaaaaaa-2222-4222-8222-222222222222", question: "Q2", passage: null };
  const two = [
    { id: "u1", sender: "user", text: "Q1", timestamp: 1, threadId: openWiki.id, turn: t1 },
    { id: "b1", sender: "bot", text: "<p>ANSWER-1</p>", timestamp: 2, threadId: openWiki.id },
    { id: "u2", sender: "user", text: "Q2", timestamp: 3, threadId: openWiki.id, turn: t2 },
    { id: "b2", sender: "bot", text: "<p>ANSWER-2</p>", timestamp: 4, threadId: openWiki.id },
  ];
  const one = two.slice(0, 2);
  const page = (turnRunning: boolean) => ({ ...PAGE, closedAt: null, turnRunning, readOnly: false });
  const continueUnder = (h: Race) => h.chatMessages.querySelector(".chat-wiki-continue")?.previousElementSibling?.textContent ?? "";
  const drawn = async () => {
    const h = await raceHarness([{ ...openWiki }]);
    h.made.load(openWiki.id);
    await settleAll();
    h.answer(openWiki.id, { messages: two, wikiPage: page(false) });
    await settleAll();
    expect(continueUnder(h)).toContain("ANSWER-2");
    return h;
  };

  test("a re-read sent before a newer thread read, landing after it, neither moves Continue back nor sets the turn running", async () => {
    const h = await drawn();
    h.made.refresh(openWiki.id);
    h.made.load(openWiki.id);
    await settleAll();
    expect(h.held(openWiki.id)).toBe(2);
    h.answer(openWiki.id, { messages: two, wikiPage: page(false) }, 1);
    await settleAll();
    h.answer(openWiki.id, { messages: one, wikiPage: page(true) }, 0);
    await settleAll();
    expect(continueUnder(h)).toContain("ANSWER-2");
    (h.bar.querySelector("[data-wiki-start-over]") as unknown as { click(): void }).click();
    await settleAll();
    expect(closePosts(h).length).toBe(1);
  });
});

describe("the round-2 claims, pinned (class check round 3)", () => {
  const page = (o: { turnRunning: boolean; readOnly: boolean }) => ({ ...PAGE, closedAt: null, ...o });

  test("the re-read takes its stamp before the fetch: a live user message arriving while it is out keeps Start over refused", async () => {
    const h = await raceHarness([{ ...openWiki }]);
    h.made.load(openWiki.id);
    await settleAll();
    h.answer(openWiki.id, { messages: [], wikiPage: page({ turnRunning: false, readOnly: false }) });
    await settleAll();
    h.made.refresh(openWiki.id);
    await settleAll();
    h.made.noteLive(openWiki.id, "user");
    h.answer(openWiki.id, { messages: [], wikiPage: page({ turnRunning: false, readOnly: false }) });
    await settleAll();
    (h.bar.querySelector("[data-wiki-start-over]") as unknown as { click(): void }).click();
    await settleAll();
    expect(closePosts(h).length).toBe(0);
    expect(h.bar.querySelector("[data-wiki-bar-error]")?.textContent).toContain("still running");
  });
});

/**
 * The bar's own awaits (architecture review 2026-12-07, F11 and F12): an
 * «Earlier discussions» pick and a Start over act on the thread and the
 * conversation they were pressed on. The real bar over a happy-dom document of
 * its own; the look-up (per thread id) and the close are held until the test
 * releases them. `select` is a thread pick (it takes the next pick generation,
 * as the real `selectThread` does); `setActive` moves the reader without one,
 * the way a user switch does.
 */
async function barAwaitHarness(threads: Record<string, unknown>[], activeThreadId: string) {
  const held: Record<string, (() => void) | undefined> = {};
  const selected: string[] = [];
  const holdFor = (key: string) => new Promise<void>((r) => (held[key] = r));
  const authedFetch = async (url: string, init?: FetchCall["init"]) => {
    if (url.includes("closed=1")) {
      const closed = [{ id: "t-old", closedAt: 1 }, { id: "t-older", closedAt: 0 }];
      return { ok: true, status: 200, json: () => Promise.resolve({ closed, closedTotal: 2 }) };
    }
    if (url === "/api/wiki/discuss/thread/close" && init?.method === "POST") {
      await holdFor("close");
      return { ok: false, status: 500, json: () => Promise.resolve({ error: "the disk is full" }) };
    }
    return { ok: false, status: 500, json: () => Promise.resolve(null) };
  };
  const win = new Window();
  const document = win.document;
  const chatMessages = document.createElement("div");
  const bar = document.createElement("div");
  bar.id = "chatWikiBar";
  document.body.append(chatMessages, bar);
  const body =
    "var document = ctx.document; var chatMessages = ctx.chatMessages; var threads = ctx.threads;" +
    "var chatInput = ctx.document.createElement('textarea'); var chatSend = null;" +
    "var formatWebHtml = function(s){ return s; }; var activeThreadId = ctx.activeThreadId; var activeConvId = 'c1';" +
    "var navigator = {}; var threadReadGen = 0; var authedFetch = ctx.authedFetch;" +
    "function escapeHtml(s){ return String(s); } function escapeAttr(s){ return String(s); }" +
    "function lookUpLinkedThread(id){ return ctx.lookUp(id); } function renderThreadList(){}" +
    // A pick that changes the thread takes the next generation, as the real selectThread does (pinned below).
    "function selectThread(id){ if (id !== activeThreadId) threadPickGen++; ctx.selected.push(id); activeThreadId = id; }" +
    threadKindScript() +
    wikiThreadBarScript() +
    "return { renderWikiBar: renderWikiBar, select: selectThread, setActive: function(t, c){ activeThreadId = t; activeConvId = c; } };";
  const made = new Function("ctx", body)({
    document,
    chatMessages,
    threads,
    activeThreadId,
    authedFetch,
    selected,
    lookUp: (id: string) => {
      threads.push({ id, name: "wiki: harbour", kind: "wiki", wiki: "harbour", relPath: "notes/harbour.md", closedAt: 1 });
      return holdFor("lookUp:" + id);
    },
  }) as {
    renderWikiBar: (threadId: string, page: Record<string, unknown> | null, fromRead: boolean) => void;
    select: (threadId: string) => void;
    setActive: (threadId: string | null, convId: string) => void;
  };
  const release = (key: string) => {
    held[key]!();
    held[key] = undefined;
  };
  return { made, bar, selected, release };
}

describe("the bar's awaits act only on the view they were pressed in (F11, F12)", () => {
  const otherWiki = { id: "t-other", name: "wiki: ferry", kind: "wiki", wiki: "harbour", relPath: "notes/ferry.md" };
  const writablePage = { ...PAGE, closedAt: null, turnRunning: false, readOnly: false };

  const pickEarlier = async () => {
    const h = await barAwaitHarness([{ ...openWiki }, { ...otherWiki }], openWiki.id);
    h.made.renderWikiBar(openWiki.id, writablePage, true);
    await settleAll();
    (h.bar.querySelector('[data-wiki-earlier="t-old"]') as unknown as { click(): void }).click();
    await settleAll();
    return h;
  };

  test("F11: a newer thread picked while the earlier discussion's look-up runs is not overridden", async () => {
    const h = await pickEarlier();
    h.made.select(otherWiki.id);
    h.release("lookUp:t-old");
    await settleAll();
    expect(h.selected).toEqual([otherWiki.id]);
  });

  test("F11: after a user switch, the earlier discussion does not land in the other user's conversation", async () => {
    const h = await pickEarlier();
    h.made.setActive(openWiki.id, "c2");
    h.release("lookUp:t-old");
    await settleAll();
    expect(h.selected).toEqual([]);
  });

  test("F11: with nothing moved, the earlier discussion opens", async () => {
    const h = await pickEarlier();
    h.release("lookUp:t-old");
    await settleAll();
    expect(h.selected).toEqual(["t-old"]);
  });

  // Fix round 1, finding 2: the guard compares picks, not values.
  test("F11 (a): two earlier discussions picked while both look-ups run, landing in click order: the newer pick opens", async () => {
    const h = await pickEarlier();
    (h.bar.querySelector('[data-wiki-earlier="t-older"]') as unknown as { click(): void }).click();
    await settleAll();
    h.release("lookUp:t-old");
    await settleAll();
    h.release("lookUp:t-older");
    await settleAll();
    expect(h.selected).toEqual(["t-older"]);
  });

  test("F11 (b): an earlier discussion picked, then two other picks ending back on the first thread: the look-up opens nothing", async () => {
    const h = await pickEarlier();
    h.made.select(otherWiki.id);
    h.made.select(openWiki.id);
    h.release("lookUp:t-old");
    await settleAll();
    expect(h.selected).toEqual([otherWiki.id, openWiki.id]);
  });

  test("F12: a Start over failing after the reader moved to another thread writes nothing into that thread's bar", async () => {
    const h = await barAwaitHarness([{ ...openWiki }, { ...otherWiki }], openWiki.id);
    h.made.renderWikiBar(openWiki.id, writablePage, true);
    await settleAll();
    (h.bar.querySelector("[data-wiki-start-over]") as unknown as { click(): void }).click();
    await settleAll();
    h.made.setActive(otherWiki.id, "c1");
    h.made.renderWikiBar(otherWiki.id, { ...writablePage, relPath: otherWiki.relPath, title: "Ferry note" }, false);
    h.release("close");
    await settleAll();
    expect(h.bar.querySelector("[data-wiki-page-title]")?.textContent).toBe("Ferry note");
    expect(h.bar.querySelector("[data-wiki-bar-error]")?.textContent ?? "").toBe("");
  });

  test("F12: on the thread it was pressed on, the failure is shown", async () => {
    const h = await barAwaitHarness([{ ...openWiki }], openWiki.id);
    h.made.renderWikiBar(openWiki.id, writablePage, true);
    await settleAll();
    (h.bar.querySelector("[data-wiki-start-over]") as unknown as { click(): void }).click();
    await settleAll();
    h.release("close");
    await settleAll();
    expect(h.bar.querySelector("[data-wiki-bar-error]")?.textContent).toBe("Start over failed: the disk is full.");
  });
});

/** Fix round 1, findings 2 and 3, on the real thread manager: a pick takes the
 *  next generation, and a look-up joins only the list it was asked for. */
describe("the real thread manager's pick generation and look-up", () => {
  const closedWiki = { id: "t-closed", name: "wiki: harbour", kind: "wiki", wiki: "harbour", relPath: "notes/harbour.md", closedAt: 1 };
  const settle = async () => {
    for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
  };

  test("selectThread takes the next pick generation", async () => {
    const h = await raceHarness([{ ...openWiki }], { realSelect: true });
    const before = h.made.pickGen();
    h.made.select(openWiki.id);
    expect(h.made.pickGen()).toBe(before + 1);
  });

  test("a look-up answering after a conversation switch does not join the new user's list", async () => {
    const h = await raceHarness([{ ...openWiki }], { realSelect: true });
    const looking = h.made.lookUp(closedWiki.id);
    await settle();
    h.made.setConv("c2");
    h.answer("lookup:" + closedWiki.id, { thread: closedWiki });
    await looking;
    expect(h.made.find(closedWiki.id)).toBe(null);
  });

  test("a look-up answering with nothing moved joins the list", async () => {
    const h = await raceHarness([{ ...openWiki }], { realSelect: true });
    const looking = h.made.lookUp(closedWiki.id);
    await settle();
    h.answer("lookup:" + closedWiki.id, { thread: closedWiki });
    await looking;
    expect(h.made.find(closedWiki.id)).toMatchObject({ id: closedWiki.id });
  });
});

/** Fix round 2, finding 3, on the real thread manager and the real bar: a
 *  redraw of the thread shown is no pick, so it leaves a pending «Earlier
 *  discussions» look-up standing; a pick of another thread still outdates it. */
describe("a redraw of the shown thread does not cancel an Earlier pick (fix round 2)", () => {
  const settle = async () => {
    for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
  };
  const oldWiki = { id: "t-old", name: "wiki: harbour", kind: "wiki", wiki: "harbour", relPath: "notes/harbour.md", closedAt: 1 };
  const otherWiki = { id: "t-other", name: "wiki: ferry", kind: "wiki", wiki: "harbour", relPath: "notes/ferry.md" };
  const pressEarlier = async (threads: Record<string, unknown>[]) => {
    const h = await raceHarness(threads, { realSelect: true });
    h.made.select(openWiki.id);
    h.made.renderWikiBar(openWiki.id, { ...PAGE, closedAt: null, turnRunning: false, readOnly: false }, true);
    await settle();
    (h.bar.querySelector('[data-wiki-earlier="t-old"]') as unknown as { click(): void }).click();
    await settle();
    expect(h.held("lookup:t-old")).toBe(1);
    return h;
  };

  test("the shown thread closed here (a transient_error reason:'closed', a send refusal) while the look-up runs: the earlier discussion still opens", async () => {
    const h = await pressEarlier([{ ...openWiki }]);
    h.made.closedHere(openWiki.id, null);
    h.answer("lookup:t-old", { thread: oldWiki });
    await settle();
    expect(h.made.active()).toBe("t-old");
  });

  test("a pick of another thread while the look-up runs still wins", async () => {
    const h = await pressEarlier([{ ...openWiki }, { ...otherWiki }]);
    h.made.select(otherWiki.id);
    h.answer("lookup:t-old", { thread: oldWiki });
    await settle();
    expect(h.made.active()).toBe(otherWiki.id);
  });
});
