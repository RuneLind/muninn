import { describe, expect, test } from "bun:test";
import path from "node:path";
import { Window } from "happy-dom";
import { threadKindScript, threadManagerScript } from "./thread-manager.ts";
import { CHAT_WIKI_CLOSED_MODEL_TEXT, CHAT_WIKI_CLOSED_READONLY_TEXT, wikiThreadBarScript } from "./wiki-thread-bar.ts";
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

describe("/chat on a wiki thread whose turn proposed an edit", () => {
  test("the known markers: the current one first, then the retired one that named the Discuss tab", () => {
    expect(STORED_EDIT_MARKERS).toEqual([STORED_EDIT_MARKER, OLD_MARKER]);
    expect(STORED_EDIT_MARKER).not.toContain("Discuss tab");
  });

  for (const [label, marker] of [["current", STORED_EDIT_MARKER], ["retired (before P6)", OLD_MARKER]] as const) {
    test(`a closed one with the ${label} marker says the earlier discussion cannot apply it`, async () => {
      expect(EARLIER_EDIT_NOTE).toContain("earlier discussion cannot apply it");
      const h = await harness([chat, closedWiki], closedWiki.id);
      const text = h.showStored(closedWiki.id, answerWith(marker));
      expect(text).not.toContain("preview and apply");
      expect(text).toContain(NOTE_TEXT);
      // The rest of the answer stays.
      expect(text).toContain("The page says six; the timetable says seven.");
      expect(text).toContain("Read: notes/harbour.md");
    });

    test(`an open one with the ${label} marker shows the current pointer: the edit's card on the page`, async () => {
      const h = await harness([chat, openWiki], openWiki.id);
      const text = h.showStored(openWiki.id, answerWith(marker));
      expect(text).toContain("(Proposed edit: preview and apply it in its card on the wiki page.)");
      expect(text).not.toContain("Discuss tab");
      expect(text).not.toContain("earlier discussion cannot apply");
    });
  }

  test("a chat thread's message is left as it is, whichever marker it carries", async () => {
    const h = await harness([chat, closedWiki], chat.id);
    expect(h.showStored(chat.id, ANSWER)).toContain("(Proposed edit: preview and apply it in its card on the wiki page.)");
    expect(h.showStored(chat.id, answerWith(OLD_MARKER))).toContain("(Proposed edit: preview and apply it in the page's Discuss tab.)");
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
    // D14's note once a read has named the wiki writable (fix round 2: before that, a neutral one).
    h.made.renderWikiBar(closedWiki.id, { ...PAGE, readOnly: false }, true);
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
    if (url === "/api/wiki/discuss/thread/close" && init?.method === "POST") {
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ closed: true }) });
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
    "var streamingRawText = ''; var streamingRafPending = false; var activeToolContainer = null; var activeToolCount = 0;" +
    "var inspectorTab = 'details'; var inspectorUserPickedTab = false; var inspectorAgentsAutoFocused = false; var inspectorAgentsHasNew = false;" +
    "function sanitizeHtml(h){ return h; } function enhanceCodeTabs(){} function enhanceCodeBlocks(){}" +
    "function augmentIndexLinks(){} function augmentIssueLinks(){} function renderSlackMrkdwn(s){ return s; }" +
    "function avatarColor(){ return '#000'; } function formatTime(){ return ''; } function timeAgo(){ return ''; }" +
    "function escapeHtml(s){ return String(s); } function escapeAttr(s){ return String(s); }" +
    "function scrollToBottom(){} function attachFeedbackControls(){} function loadToolCallsFromTrace(){}" +
    "function closeJiraEntry(){} function resetJiraCards(){} function refreshJiraCards(){}" +
    "function fetchDevRun(){} function renderRunAffordance(){} function updateInspector(){} function syncConnectorDropdown(){}" +
    "var conversations = { c1: { type: 'web', messages: [] }, c2: { type: 'web', messages: [] } }; var activeConvId = 'c1'; var navigator = {};" +
    "var authedFetch = ctx.authedFetch;" +
    (opts.realSelect
      ? threadManagerScript()
      : "function peerDisplayName(n){ return n; } function lookUpLinkedThread(){ return Promise.resolve(); } function renderThreadList(){}" +
        "function selectThread(id){ ctx.selected.push(id); activeThreadId = id; }" +
        threadKindScript()) +
    wikiThreadBarScript() +
    (await appendBlockSource()) +
    (await loadThreadSource()) +
    "return { load: loadThreadMessages, active: function(){ return activeThreadId; }, select: selectThread," +
    " noteLive: noteWikiLiveMessage, refresh: refreshWikiTurns," +
    // A move that starts no read: the bot/user switch's reset (clearChat's placeholder), or a conversation change.
    " moveTo: function(convId, threadId){ activeConvId = convId; activeThreadId = threadId; chatMessages.innerHTML = '<div class=\"empty-state\">Select a thread from the sidebar</div>'; }," +
    " setConv: function(convId){ activeConvId = convId; } };";
  const made = new Function("ctx", body)({ document, chatMessages, threads, formatWebHtml, authedFetch, selected, chatInput, chatSend, chatHeader, threadList }) as {
    load: (threadId: string) => Promise<void>;
    active: () => string | null;
    select: (threadId: string) => void;
    noteLive: (threadId: string, sender: string) => void;
    refresh: (threadId: string) => Promise<void>;
    moveTo: (convId: string, threadId: string | null) => void;
    setConv: (convId: string) => void;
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

  test("control: a read sent after the live user message still refuses Start over while the turn runs", async () => {
    const h = await raceHarness([{ ...openWiki }]);
    h.made.noteLive(openWiki.id, "user");
    const load = h.made.load(openWiki.id);
    await settleAll();
    h.answer(openWiki.id, { messages: [], wikiPage: livePage(true) });
    await load;
    (h.bar.querySelector("[data-wiki-start-over]") as unknown as { click(): void }).click();
    await settleAll();
    expect(closePosts(h).length).toBe(0);
    expect(h.bar.querySelector("[data-wiki-bar-error]")?.textContent).toContain("still running");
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

  test("control: the active thread's own failed read still says it failed", async () => {
    const h = await raceHarness([{ ...wikiB }]);
    const b = h.made.load(wikiB.id);
    await settleAll();
    h.fail(wikiB.id, new TypeError("Failed to fetch"));
    await b;
    expect(h.chatMessages.textContent).toContain("Failed to load messages");
  });
});

describe("a closed thread on a read-only wiki, selected in /chat (fix round 2, finding 3)", () => {
  const MAIN = { id: "t-main", name: "main", kind: "chat" };
  const closedRO = { id: "t-ro", name: "wiki: harbour", kind: "wiki", wiki: "harbour", relPath: "notes/harbour.md", closedAt: 5 };
  const read = (readOnly: boolean) => ({
    messages: [{ id: "t-ro-b1", sender: "bot", text: "<p>OLD-ANSWER</p>", timestamp: 1, threadId: closedRO.id }],
    wikiPage: { ...PAGE, closedAt: 5, turnRunning: false, readOnly },
  });
  const note = (h: { bar: { querySelector(s: string): { textContent: string | null } | null } }) => h.bar.querySelector("[data-wiki-closed]")?.textContent ?? "";

  test("before the read answers, neither the box nor the bar says the page's next question starts a new discussion; after a read-only read both say read-only", async () => {
    const h = await raceHarness([MAIN, { ...closedRO }], { realSelect: true });
    h.made.select(closedRO.id);
    await settleAll();
    expect(h.chatInput.disabled).toBe(true);
    expect(note(h)).not.toBe("");
    expect(h.chatInput.placeholder).not.toContain(D14);
    expect(note(h)).not.toContain(D14);
    h.answer(closedRO.id, read(true));
    await settleAll();
    expect(h.chatMessages.textContent).toContain("OLD-ANSWER");
    expect(h.chatInput.placeholder).not.toContain(D14);
    expect(note(h)).not.toContain(D14);
    expect(h.chatInput.placeholder).toBe(CHAT_WIKI_CLOSED_READONLY_TEXT);
    expect(note(h)).toBe(CHAT_WIKI_CLOSED_READONLY_TEXT);
  });

  test("a read-only read that is also model-allowed (WIKI_MODEL_ROOTS) says so in both, and no old no-model string", async () => {
    const h = await raceHarness([MAIN, { ...closedRO }], { realSelect: true });
    h.made.select(closedRO.id);
    await settleAll();
    const r = read(true);
    h.answer(closedRO.id, { ...r, wikiPage: { ...r.wikiPage, modelAllowed: true } });
    await settleAll();
    expect(h.chatInput.placeholder).toBe(CHAT_WIKI_CLOSED_MODEL_TEXT);
    expect(note(h)).toBe(CHAT_WIKI_CLOSED_MODEL_TEXT);
    for (const phrase of ["sent to a model", "model call", "never sent"]) expect(note(h)).not.toContain(phrase);
  });

  test("modelAllowed without readOnly changes nothing: D14's note", async () => {
    const h = await raceHarness([MAIN, { ...closedRO }], { realSelect: true });
    h.made.select(closedRO.id);
    await settleAll();
    const r = read(false);
    h.answer(closedRO.id, { ...r, wikiPage: { ...r.wikiPage, modelAllowed: true } });
    await settleAll();
    expect(note(h)).toContain(D14);
  });

  test("a failed read leaves neither saying it", async () => {
    const h = await raceHarness([MAIN, { ...closedRO }], { realSelect: true });
    h.made.select(closedRO.id);
    await settleAll();
    h.fail(closedRO.id, new TypeError("Failed to fetch"));
    await settleAll();
    expect(h.chatMessages.textContent).toContain("Failed to load messages");
    expect(h.chatInput.placeholder).not.toContain(D14);
    expect(note(h)).not.toContain(D14);
    expect(note(h)).not.toBe("");
  });

  test("control: a read saying the wiki is writable puts D14's note in both", async () => {
    const h = await raceHarness([MAIN, { ...closedRO }], { realSelect: true });
    h.made.select(closedRO.id);
    await settleAll();
    h.answer(closedRO.id, read(false));
    await settleAll();
    expect(h.chatInput.placeholder).toContain(D14);
    expect(note(h)).toContain(D14);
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

  test("a stale read naming the still-shown thread closed elsewhere draws nothing itself: the thread is selected again (a fresh read) to draw it closed", async () => {
    const threadA = { ...wikiA } as Record<string, unknown>;
    const h = await raceHarness([threadA, { ...wikiB }]);
    const which = await place(h, "stale", "same thread never left");
    land(h, "success", which, pageOf(wikiA.relPath, "Harbour note", 99));
    await settleAll();
    expect(threadA.closedAt).toBe(99);
    expect(h.selected).toEqual([wikiA.id]);
    expect(h.chatMessages.textContent).not.toContain("JUDGED-ANSWER");
  });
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

  test("of two re-reads, the older landing last does not move Continue back", async () => {
    const h = await drawn();
    h.made.refresh(openWiki.id);
    h.made.refresh(openWiki.id);
    await settleAll();
    h.answer(openWiki.id, { messages: two, wikiPage: page(false) }, 1);
    await settleAll();
    h.answer(openWiki.id, { messages: one, wikiPage: page(false) }, 0);
    await settleAll();
    expect(continueUnder(h)).toContain("ANSWER-2");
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

  test("readOnly is seeded by a read whose stamp moved: a writable read sent before a live answer still offers Start over", async () => {
    const h = await raceHarness([{ ...openWiki }]);
    h.made.load(openWiki.id);
    await settleAll();
    h.made.noteLive(openWiki.id, "bot");
    h.answer(openWiki.id, { messages: [], wikiPage: page({ turnRunning: false, readOnly: false }) });
    await settleAll();
    expect(h.bar.querySelector("[data-wiki-start-over]")).not.toBeNull();
  });
});
