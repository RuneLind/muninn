import { test, expect, describe } from "bun:test";
import path from "node:path";
import {
  articleChatHint,
  articleChatContextHtml,
  ARTICLE_HINT_MAX,
  ARTICLE_QUESTION_PLACEHOLDER,
  botDefaultOptionLabel,
  captureChatOptFocus,
  chatEscBarHtml,
  chatOptConflictFootHtml,
  chatOptEscapeAction,
  chatOptNameChipsHtml,
  chatOptNameSource,
  chatOptQuestion,
  chatOptQuestionHtml,
  chatOptQuestionReadOnly,
  chatOptStatusLines,
  chatOptSuggestionsHtml,
  chatOptSummaryHtml,
  chatOptSummaryTextHtml,
  chatUserStorageKey,
  chosenSupportsWebTools,
  composeDeclineQuestion,
  conflictCopy,
  conflictStatusLine,
  connectorOptionLabel,
  connectorStorageValue,
  declineChatBarHtml,
  discussArticleBtnHtml,
  shouldCloseArticleChatOnNavigate,
  suggestedQuestions,
  draftPlanSuggestion,
  threadNameSuggestions,
  CHAT_OPT_ADV_ID,
  CHAT_OPT_EMPTY_QUESTION,
  CHAT_OPT_NAME_CHIP_ATTR,
  CHAT_OPT_SUGGEST_ATTR,
  DIRECT_QUESTION_PLACEHOLDER,
  SUGGESTION_LABEL_MAX,
  CHAT_OPT_FORCE_ID,
  CHAT_OPT_QUESTION_ID,
  CHAT_OPT_SEND_THERE_ID,
  DECLINE_CHAT_BTN_ID,
  DISCUSS_ARTICLE_BTN_ID,
  pickConnectorId,
  pickUserId,
  previewThreadName,
  shouldCloseChatOptions,
  summaryThreadName,
  wikiConnectorStorageKey,
  WIKI_CONNECTOR_DEFAULT,
  type ChatEscTurn,
  type ChatOptArticle,
  type ChatOptClickContext,
  type ChatTarget,
  type ChatTargetConnector,
} from "./wiki-chat-target.ts";
import { explainLabel } from "./wiki-explain.ts";

const CONNECTORS: ChatTargetConnector[] = [
  { id: "c-cli", name: "Sonnet (CLI)", connectorType: "claude-cli", supportsWebTools: true },
  { id: "c-cop", name: "Copilot", connectorType: "copilot-sdk", supportsWebTools: false },
];

const target = (over: Partial<ChatTarget> = {}): ChatTarget => ({
  botName: "jarvis",
  users: [{ id: "u1", name: "rune" }, { id: "u2", name: "other" }],
  defaultUserId: "u2",
  connectors: CONNECTORS,
  botDefault: { connectorType: "claude-sdk", model: "sonnet", supportsWebTools: true },
  ...over,
});

describe("pickUserId", () => {

  test("a remembered user the bot no longer has does NOT win", () => {
    // The chat-page key is shared across bots, so a stale id from another bot is
    // the normal case, not an edge one.
    expect(pickUserId(target(), "someone-else")).toBe("u2");
  });

  test("several users and no usable mapping resolves to nothing — never positional", () => {
    expect(pickUserId(target({ defaultUserId: null }), null)).toBe("");
  });
});

describe("pickConnectorId", () => {

  test("the failure branch's absent fields don't throw", () => {
    // The route ships bot/reason/error ONLY when it couldn't resolve a target.
    const failed: ChatTarget = { botName: null, reason: "needs_bot", bots: [{ name: "jarvis" }] };
    expect(pickConnectorId(failed, "c-cli", "c-cop")).toBe("");
    expect(pickUserId(failed, "u1")).toBe("");
    expect(chosenSupportsWebTools(failed, "c-cli")).toBe(false);
  });
});

describe("shouldCloseChatOptions", () => {
  const ctx = (over: Partial<ChatOptClickContext> = {}): ChatOptClickContext => ({
    open: true,
    attached: true,
    inPanel: false,
    inOpener: false,
    sending: false,
    ...over,
  });

  test("a DETACHED target is not an outside click — the submit self-close", () => {
    // `submitChatOptions` sets `sending` and re-renders synchronously before its
    // first await, so the Send button the user just clicked is gone from the
    // document by the time this listener runs. Reading `closest("#wikiChatOpt")`
    // on it returns null, the panel closed, and the in-flight submit then saw
    // `chatOpt !== state` and closed the pre-opened tab — thread and seed created
    // server-side, nothing shown, retry hitting `alreadyQueued`.
    expect(shouldCloseChatOptions(ctx({ attached: false, inPanel: false }))).toBe(false);
    // Belt and braces: nothing closes it while a submit is in flight either.
    expect(shouldCloseChatOptions(ctx({ sending: true }))).toBe(false);
  });
});

// ── Article mode ("💬 Discuss") ──────────────────────────────────────

describe("article popover prefill + hint", () => {
  const page = (over: Partial<ChatOptArticle> = {}): ChatOptArticle => ({
    name: "Wiki gardener",
    title: "Wiki gardener",
    relPath: "projects/muninn/wiki-gardener.md",
    ...over,
  });

  test("direct mode gets the same field with a mode-appropriate placeholder", () => {
    const html = chatOptQuestionHtml("direct", "prefilled from the Ask box");
    expect(html).toContain('id="' + CHAT_OPT_QUESTION_ID + '"');
    expect(html).toContain(">prefilled from the Ask box</textarea>");
    expect(html).toContain(DIRECT_QUESTION_PLACEHOLDER);
    expect(html).not.toContain(ARTICLE_QUESTION_PLACEHOLDER);
  });

  test("page text is escaped at every sink", () => {
    const html =
      articleChatContextHtml(page({ title: "<img src=x>", desc: '"><script>alert(1)</script>' })) +
      chatOptQuestionHtml("article", "<b>q</b>");
    expect(html).not.toContain("<img src=x>");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<b>q</b>");
  });
});

// ── Suggestions: starter questions + thread names ────────────────────

describe("suggestedQuestions", () => {
  const page: ChatOptArticle = {
    name: "Wiki gardener",
    title: "Wiki gardener",
    relPath: "projects/muninn/wiki-gardener.md",
  };

  test("the chips render as fill-the-box buttons, escaped, with the full question in title=", () => {
    const html = chatOptSuggestionsHtml(
      [{ label: "Summarise it", question: 'Summarise "<b>x</b>" & tell me' }],
      "Ask about this page",
    );
    expect(html).toContain(CHAT_OPT_SUGGEST_ATTR + "=");
    expect(html).toContain("Ask about this page");
    expect(html).toContain("title=");
    expect(html).not.toContain("<b>x</b>");
    expect(html).toContain("&amp;");
    // A chip is a button, never a submit — the whole rule is "fills the box".
    expect(html).toContain('type="button"');
    // Nothing to suggest ⇒ no heading either (an empty labelled row reads broken).
    expect(chatOptSuggestionsHtml([], "Ask about this page")).toBe("");
  });
});

describe("chatOptSummaryHtml", () => {

  test("every part is escaped", () => {
    const html = chatOptSummaryTextHtml({
      userName: "<img src=x>", modelLabel: "<b>m</b>", threadName: '"><script>',
    });
    expect(html).not.toContain("<img src=x>");
    expect(html).not.toContain("<b>m</b>");
    expect(html).not.toContain("<script>");
  });
});

/**
 * The OTHER 409: the name collided with a thread that is not this article's.
 *
 * `findThreadByName` is (user, bot, name)-scoped and article names are page
 * titles, so a collision proves nothing — 13 colliding title groups over 30
 * mimir+jarvis pages, cross-wiki collisions on one bot, and any `/topic` chat
 * thread can own the name. The route checks the colliding thread's description
 * tag; when it doesn't match, "Send there →" would cross-seed a conversation
 * about something else entirely.
 */
describe("nameTaken — the collision that is NOT this article's thread", () => {
  test("offers ONLY a new thread, and makes it the primary action", () => {
    const foot = chatOptConflictFootHtml({ nameTaken: true });
    expect(foot).not.toContain(CHAT_OPT_SEND_THERE_ID);
    expect(foot).not.toContain("Send there");
    expect(foot).toContain(CHAT_OPT_FORCE_ID);
    expect(foot).toContain("Start new thread");
    // Primary treatment: the sole action is no longer the ghost second choice.
    expect(foot).not.toContain("ghost");
  });
});

describe("chatEscBarHtml", () => {
  const turn = (over: Partial<ChatEscTurn> = {}): ChatEscTurn => ({
    answer: "the wiki's answer",
    ...over,
  });

  test("a REALISED escalation outranks the decline hook — the link is never shadowed", () => {
    // The thread exists and this link is the reader's only way back to it. With
    // the decline check first the bar went on saying "Ask in chat instead →" and
    // the second click walked 409 recovery for a thread they couldn't reach.
    const done = chatEscBarHtml(
      turn({ declined: "low_confidence", chatEsc: { status: "done", chatUrl: "/chat?x=1", opened: true } }),
    );
    expect(done).toContain("/chat?x=1");
    expect(done).toContain("✓ Opened in chat →");
    expect(done).not.toContain(DECLINE_CHAT_BTN_ID);

    const exists = chatEscBarHtml(
      turn({ declined: "no_hits", chatEsc: { status: "exists", chatUrl: "/chat?x=2" } }),
    );
    expect(exists).toContain("/chat?x=2");
    expect(exists).toContain("Start new thread");
    expect(exists).not.toContain(DECLINE_CHAT_BTN_ID);
  });

  test("escapes the url and the error message", () => {
    expect(
      chatEscBarHtml(turn({ chatEsc: { status: "done", chatUrl: '"><script>' } })),
    ).not.toContain("<script>");
    expect(
      chatEscBarHtml(turn({ chatEsc: { status: "error", message: "<img onerror=1>" } })),
    ).not.toContain("<img");
  });
});
