/**
 * A line about what a turn stored (`chat-notice-ui.ts`) on the /chat page: it can arrive
 * while the next answer streams, and it must not act as that answer.
 *
 * Harness: the real `handleWsEvent`, `appendMessage`, `loadThreadMessages`, streaming UI and
 * notice script, all lifted out of the page as it is served, over a happy-dom document of its own.
 */
import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { formatWebHtml } from "../../../web/web-format.ts";
import { renderChatPage } from "../page.ts";
import { chatNoticeScript } from "./chat-notice-ui.ts";
import { streamingUiScript } from "./streaming-ui.ts";
import { threadKindScript } from "./thread-manager.ts";
import { wikiThreadBarScript } from "./wiki-thread-bar.ts";

const PAGE = await renderChatPage();
/** A component's script, only if the served page carries it. */
function injected(script: string): string {
  if (!PAGE.includes(script)) throw new Error("the chat page does not carry this script");
  return script;
}
function lift(from: string, to: string): string {
  const start = PAGE.indexOf(from);
  const end = PAGE.indexOf(to, start);
  if (start === -1 || end === -1) throw new Error("chat page markers moved: update this extraction");
  return PAGE.slice(start, end);
}

type Row = { id: string; sender: string; text: string; timestamp: number; threadId: string };

function harness(stored: Record<string, Row[]> = {}) {
  const document = new Window().document;
  const chatMessages = document.createElement("div");
  const chatStatus = document.createElement("div");
  document.body.append(chatMessages, chatStatus);
  const seen = { gates: [] as string[], sanitized: [] as string[] };
  const body =
    "var document = ctx.document; var chatMessages = ctx.chatMessages; var chatStatus = ctx.chatStatus; var seen = ctx.seen; var formatWebHtml = ctx.formatWebHtml;" +
    "var threads = [{ id: 't-1', name: 'main', messageCount: 4 }, { id: 't-2', name: 'other', messageCount: 2 }]; var activeThreadId = 't-1'; var activeConvId = 'c1';" +
    "var conversations = { c1: { type: 'web', messages: [], status: '' }, c2: { type: 'web', messages: [], status: '' } };" +
    "var selectedBot = 'ivar'; var selectedUserId = 'u1'; var selectedUsername = 'Kari'; var bots = []; var liveSnapshot = {}; var lastResponseMeta = {}; var threadReadGen = 0;" +
    "var chatInput = document.createElement('textarea'); var RESEARCH_MARKER = '<!-- research-card -->'; var isResearchThread = false; var devRun = null; var devRunEvents = {};" +
    "var pendingHandoffRoles = []; var pendingOrchestrate = false; var awaitingSpecReview = false; var specGenerated = false; var specApproved = false;" +
    "var researchIssueKey = null; var reportExists = false; var activeToolContainer = null; var activeToolCount = 0;" +
    "var inspectorTab; var inspectorUserPickedTab; var inspectorAgentsAutoFocused; var inspectorAgentsHasNew;" +
    "function sanitizeHtml(h){ seen.sanitized.push(h); return h; } function enhanceCodeTabs(){} function enhanceCodeBlocks(){} function augmentIndexLinks(){} function augmentIssueLinks(){}" +
    "function renderSlackMrkdwn(s){ return s; } function avatarColor(){ return '#000'; } function formatTime(){ return ''; } function peerDisplayName(n){ return n; }" +
    "function escapeHtml(s){ return String(s); } function escapeAttr(s){ return String(s); } function fmtMs(n){ return n; } function requestAnimationFrame(f){ f(); }" +
    "function scrollToBottom(){} function closeJiraEntry(){} function resetJiraCards(){} function refreshJiraCards(){} function appendJiraEntryControl(){} function dismissRequestProgress(){}" +
    "function renderThreadList(){} function selectThread(){} function lookUpLinkedThread(){} function updateInspector(){} function renderLiveSnapshot(){}" +
    "function updateInspectorContextUsage(){} function updateInspectorToolUsage(){} function renderLastResponseCard(){} function loadToolUsageStats(){}" +
    "function fetchDevRun(f){ seen.gates.push('dev run'); } function renderRunAffordance(){} function showSpecReview(){ seen.gates.push('spec review'); } function showHandoffConfirm(){ seen.gates.push('handoff'); }" +
    "function authedFetch(url){ var id = /thread=([^&]+)/.exec(url)[1]; return Promise.resolve({ ok: true, json: function(){ return Promise.resolve({ messages: ctx.stored[id] || [] }); } }); }" +
    injected(threadKindScript()) + injected(wikiThreadBarScript()) + injected(streamingUiScript()) + injected(chatNoticeScript()) +
    [
      lift("  async function handleWsEvent(event) {", "  // Deep-link: /chat?bot="),
      lift("  // Load messages filtered by thread from DB", "  function typePlatformLabel(type) {"),
      lift("  function peerLabelForMessage(msg) {", "  function scrollToBottom() {"),
    ].join("\n") +
    "return { event: handleWsEvent, load: loadThreadMessages, set: function(o){ if (o.research) isResearchThread = true; if (o.spec) awaitingSpecReview = true; if (o.roles) pendingHandoffRoles = o.roles; }," +
    " state: function(){ return { status: chatStatus.textContent, convStatus: conversations.c1.status, counts: threads.map(function(t){ return t.messageCount; }), kept: conversations.c1.messages.length," +
    " raw: streamingRawText, tools: activeToolContainer ? activeToolCount : null, spec: awaitingSpecReview, roles: pendingHandoffRoles.length }; } };";
  const page = new Function("ctx", body)({ document, chatMessages, chatStatus, seen, stored, formatWebHtml }) as {
    event: (e: object) => Promise<void>;
    load: (threadId: string) => Promise<void>;
    set: (o: { research?: boolean; spec?: boolean; roles?: string[] }) => void;
    state: () => Record<string, unknown>;
  };
  return {
    page, seen, chatMessages,
    notice: (over: object = {}) => page.event({ type: "notice", conversationId: "c1", threadId: "t-1", text: "Schedule saved: <code>Ferns</code>.", timestamp: 25, ...over }),
    answer: (text: string) => page.event({ type: "message", conversationId: "c1", message: { id: "b9", sender: "bot", text, timestamp: 30, threadId: "t-1" } }),
    notices: () => [...chatMessages.querySelectorAll(".chat-notice")].map((n) => n.textContent),
    order: () => [...chatMessages.children].map((n) => n.querySelector(".msg-body")?.textContent ?? n.textContent),
  };
}

describe("a notice while the next answer streams", () => {
  test("leaves the bubble, the tools, the status and the counts alone, and the answer still ends the turn", async () => {
    const h = harness();
    await h.page.event({ type: "status", conversationId: "c1", status: "Thinking" });
    await h.page.event({ type: "tool_status", conversationId: "c1", threadId: "t-1", text: "Searching", name: "search" });
    await h.page.event({ type: "text_delta", conversationId: "c1", threadId: "t-1", delta: "Half an " });
    const before = h.page.state();
    expect(before).toMatchObject({ status: "Thinking", convStatus: "Thinking", raw: "Half an ", tools: 1, counts: [4, 2], kept: 0 });

    await h.notice();
    expect(h.page.state()).toEqual(before);
    expect(h.notices()).toEqual(["Schedule saved: Ferns."]);
    expect(h.seen.sanitized).toContain("Schedule saved: <code>Ferns</code>.");
    await h.page.event({ type: "text_delta", conversationId: "c1", threadId: "t-1", delta: "answer" });
    expect(h.chatMessages.querySelector(".msg-streaming")!.textContent).toBe("Half an answer");

    await h.answer("<p>The answer</p>");
    expect(h.chatMessages.querySelector(".msg-streaming")).toBeNull();
    expect(h.page.state()).toMatchObject({ status: "", raw: "", tools: null, counts: [5, 2], kept: 1 });
    expect(h.notices()).toHaveLength(1);
  });

  test("the next answer's metadata does not land on it", async () => {
    const h = harness();
    await h.answer("<p>The answer</p>");
    await h.notice();
    await h.page.event({ type: "response_meta", conversationId: "c1", threadId: "t-1", messageId: "m-9", clientMessageId: "unknown", model: "stub" });
    expect(h.chatMessages.querySelector(".msg-feedback")!.closest(".msg-bot")!.textContent).toContain("The answer");
    expect(h.chatMessages.querySelector(".chat-notice")!.textContent).toBe("Schedule saved: Ferns.");
  });
});

test.each([[{ research: true, spec: true }, "spec review"], [{ research: true, roles: ["backend"] }, "handoff"]])("a notice opens no gate; the answer after it does: %j", async (state, gate) => {
  const h = harness();
  h.page.set(state);
  const before = h.page.state();
  await h.notice();
  expect(h.seen.gates).toEqual([]);
  expect(h.page.state()).toEqual(before);
  await h.answer("<p>The spec</p>");
  expect(h.seen.gates).toEqual([gate]);
});

test("a notice for a thread that is not open is shown there, in its place, each time the thread is opened", async () => {
  const row = (id: string, sender: string, timestamp: number, threadId: string): Row => ({ id, sender, text: id, timestamp, threadId });
  const h = harness({ "t-1": [row("one", "user", 10, "t-1")], "t-2": [row("ask", "user", 10, "t-2"), row("reply", "bot", 20, "t-2"), row("later", "user", 40, "t-2")] });
  await h.notice({ threadId: "t-2" });
  await h.notice({ threadId: "t-2", text: "Last", timestamp: 50 });
  await h.notice({ conversationId: "c2", threadId: "t-2", text: "Another conversation" });
  await h.notice({ conversationId: "c2", threadId: "t-1", text: "Another conversation" });
  expect(h.notices()).toEqual([]);
  for (let i = 0; i < 2; i++) {
    await h.page.load("t-2");
    expect(h.order()).toEqual(["ask", "reply", "Schedule saved: Ferns.", "later", "Last"]);
    await h.page.load("t-1");
    expect(h.order()).toEqual(["one"]);
  }
});
