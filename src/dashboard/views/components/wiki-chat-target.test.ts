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

  // The HTML parser drops the one newline right after the start tag; happy-dom does not, so the markup is read here.
  test("a question that starts with a newline keeps it", () => {
    expect(chatOptQuestionHtml("direct", "\nfirst <b>")).toContain(">\n\nfirst &lt;b&gt;</textarea>");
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

// ── Client call sites ────────────────────────────────────────────────
// The wiring facts that no pure helper can hold are pinned at the SOURCE level
// (the `research-page.test.ts` / `connector-selector.test.ts` precedent).
// `wiki-browser.ts` is importable since its load-time code moved into `boot()`,
// and `wiki-shell-boot.test.ts` drives it in happy-dom; these greps predate that.
//
// The dialog's DOM half now lives in `wiki-chat-options.ts` (2026-08 cut 2), so
// most of these read THAT file; the two that are genuinely about the reader shell
// — the breadcrumb's Discuss button and the navigation seam — still read
// `wiki-browser.ts`. Behaviour of the module's own listeners is additionally
// driven end-to-end in `wiki-chat-options.test.ts`.

describe("wiki reader chat-dialog wiring", () => {
  const cached = new Map<string, string>();
  async function srcOf(file: string): Promise<string> {
    let text = cached.get(file);
    if (text === undefined) {
      text = await Bun.file(path.join(import.meta.dir, file)).text();
      cached.set(file, text);
    }
    return text;
  }
  /** The reader shell. */
  const browserSrc = () => srcOf("wiki-browser.ts");
  /** The dialog module — state, render, openers, its own document listeners. */
  const optionsSrc = () => srcOf("wiki-chat-options.ts");

  /** Every spelling a top-level function declaration takes in these two files.
   *  ONE list, read by BOTH the start scan and the terminator scan below —
   *  keeping two lists is exactly how this broke: the start list learned
   *  `export function` (the module's exported seams) while the terminator scan
   *  still stopped only at the two un-exported flavours, so a body ran straight
   *  through every exported function after it. Measured on the file this test
   *  reads: `fnBody(optionsSrc, "submitChatOptions")` returned 138 lines,
   *  swallowing the exported `closeChatOptionsIfNavigatingAway` — i.e. a
   *  `not.toContain` assertion about the submitter was silently being made
   *  about a neighbour's body too. */
  const FN_KEYWORDS = [
    "\nfunction ",
    "\nasync function ",
    "\nexport function ",
    "\nexport async function ",
  ];
  /** One top-level `[export] [async] function <name>(` body, up to the next
   *  top-level function of any flavour. */
  function fnBody(src: string, name: string): string {
    let start = -1;
    for (const kw of FN_KEYWORDS) {
      start = src.indexOf(kw + name + "(");
      if (start !== -1) break;
    }
    expect(start).toBeGreaterThan(-1);
    let next = -1;
    for (const kw of FN_KEYWORDS) {
      const at = src.indexOf(kw, start + 1);
      if (at !== -1 && (next === -1 || at < next)) next = at;
    }
    return src.slice(start, next === -1 ? undefined : next);
  }

  test("fnBody stops at an EXPORTED function too", async () => {
    // The terminator scan used to look only for `\nfunction ` / `\nasync function `,
    // so the submitter's body ran 138 lines on into the exported navigation seam.
    const body = fnBody(await optionsSrc(), "submitChatOptions");
    expect(body).not.toContain("closeChatOptionsIfNavigatingAway");
    // …and it still contains its own tail, so the fix trimmed the neighbour, not the body.
    expect(body).toContain("data.nameTaken");
  });

  test("the decline opener pins the question and NEVER writes the Ask box", async () => {
    const body = fnBody(await optionsSrc(), "openDeclineChat");
    // The bug this replaced: `input.value = turn.question` clobbered the reader's
    // draft, left the failed question armed in the box, and on the Connections tab
    // wrote into a hidden textarea.
    expect(body).not.toContain("wikiAskInput");
    expect(body).not.toMatch(/\.value\s*=/);
    expect(body).toContain("pinnedQuestion");
    expect(body).toContain("composeDeclineQuestion");
    // The turn rides along so a successful escalation mirrors onto its own bar
    // (`state.turn.chatEsc`) instead of being lost with the popover.
    expect(body).toContain("turn,");
    // Carries the REASON now, not a boolean: `unreachable` must not tell the
    // seed the index was searched.
    expect(body).toContain("declineReason: turn.declined");
  });

  test("the panel shows the pinned question — it is nowhere else on screen", async () => {
    // Not in the Ask box (deliberately) and not the label shown on the turn (it is
    // composed), so without this row the only echo is the ≤50-char name preview.
    const body = fnBody(await optionsSrc(), "chatOptBodyHtml");
    expect(body).toContain("chatOptQuestionReadOnly");
    expect(body).toContain("wiki-chatopt-pinned");
    // Read-only, and escaped — a composed decline question carries the page title
    // and the selected passage.
    expect(body).toContain("esc(state.pinnedQuestion ?? state.question)");
    // …and the read-only branch is chosen INSTEAD of the editable field.
    expect(body.indexOf("wiki-chatopt-pinned")).toBeLessThan(
      body.indexOf("chatOptQuestionHtml(state.mode"),
    );
  });

  test("the click-away opener list includes the decline button", async () => {
    // Missing from `inOpener`, the button's own click reads as an outside click
    // and closes the panel it just opened.
    const src = await optionsSrc();
    const start = src.indexOf("inOpener:");
    expect(start).toBeGreaterThan(-1);
    // By identifier, not by literal — the id is shared with the render and the
    // click delegation precisely so the three can't drift.
    expect(src.slice(start, src.indexOf("sending:", start))).toContain("DECLINE_CHAT_BTN_ID");
  });

  test("the click-away opener list includes the Discuss button", async () => {
    // Same trap as the decline button: without it, the opening click reads as a
    // click-away and closes the panel it just opened.
    const src = await optionsSrc();
    const start = src.indexOf("inOpener:");
    expect(src.slice(start, src.indexOf("sending:", start))).toContain("DISCUSS_ARTICLE_BTN_ID");
  });

  test("the article opener NEVER touches the Ask box", async () => {
    // Article mode has nothing to do with the Ask tab — its question is typed in
    // the panel. (The decline hook's own regression, restated for this mode.)
    const body = fnBody(await optionsSrc(), "openArticleChat");
    expect(body).not.toContain("wikiAskInput");
    expect(body).not.toMatch(/\.value\s*=/);
    // It reads the page through the shell port (`currentArticle`, the single-page
    // payload) because that is the ONLY one carrying `desc` — the listing strips it.
    expect(body).toContain("deps.getCurrentArticle()");
    expect(body).toContain("desc: m.desc");
    expect(body).toContain('openChatOptions("article"');
  });

  test("the breadcrumb renders Discuss beside the whole-article fact check", async () => {
    // One row for the article-level actions: split across two, neither is findable.
    const src = await browserSrc();
    const bar = fnBody(src, "breadcrumbHtml");
    expect(bar).toContain("wikiFactcheckArticleBtn");
    expect(bar).toContain("discussArticleBtnHtml()");
    // And the render stamps the open page for the popover to read.
    const body = fnBody(src, "renderBreadcrumb");
    expect(body).toContain("breadcrumbHtml(m, reader)");
    expect(body).toContain("currentArticle = m");
  });

  test("the article POST sends the page as a REFERENCE, never a quoted summary", async () => {
    // The seed's title/path/description are re-resolved server-side against the
    // index; a stale client copy must not be able to put an unresolvable path in
    // front of the bot.
    const body = fnBody(await optionsSrc(), "submitChatOptions");
    expect(body).toContain('payload.mode = "article"');
    expect(body).toContain("payload.page = ");
    expect(body).toContain("payload.relPath = ");
    expect(body).not.toContain("payload.description");
  });

  test("the article opener prefills NOTHING into the question box", async () => {
    // The prefill chain is gone from the opener: an authored `description` is a
    // declarative sentence, Send is enabled on it, and one click sent the page's
    // own subtitle as the reader's question.
    const body = fnBody(await optionsSrc(), "openChatOptions");
    expect(body).not.toContain("articleChatQuestion");
    expect(body).toContain('question = ""');
  });

  test("the render preserves focus + caret across its innerHTML swap", async () => {
    // The article question box renders BEFORE the chat-target fetch settles (so
    // the reader can start typing), and that fetch's `finally` re-renders the
    // whole panel — replacing the textarea mid-word.
    const body = fnBody(await optionsSrc(), "renderChatOptions");
    expect(body).toContain("captureChatOptFocus");
    expect(body).toContain("restoreChatOptFocus");
    // Captured BEFORE the swap, restored after it.
    expect(body.indexOf("captureChatOptFocus")).toBeLessThan(body.indexOf("panel.innerHTML ="));
    expect(body.indexOf("panel.innerHTML =")).toBeLessThan(body.indexOf("restoreChatOptFocus("));
  });

  test("Escape asks before discarding a question the reader typed", async () => {
    // The question exists only inside the dialog now (in every mode), so a stray
    // Escape used to be the only copy of it gone.
    const src = await optionsSrc();
    const start = src.indexOf('if (e.key === "Escape")');
    expect(start).toBeGreaterThan(-1);
    const handler = src.slice(start, start + 900);
    expect(handler).toContain("chatOptEscapeAction");
    expect(handler).toContain("CHAT_OPT_ESC_CONFIRM");
    expect(handler).toContain("escArmed = true");
    // The confirm is gated on the reader's own edit, not on the mode.
    expect(handler).toContain("dirty: state.dirty");
  });

  test("⌘↵ submits through the SAME pre-opened-tab discipline as the button", async () => {
    // Safari blocks a `window.open` issued after an await unconditionally, so the
    // shortcut has to open the tab synchronously inside the keydown exactly as the
    // Send click does — and it must be gated like the button's disabled state, or
    // it fires a blank tab that opens and closes with no feedback.
    const src = await optionsSrc();
    const at = src.indexOf('if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey)) return;');
    expect(at).toBeGreaterThan(-1);
    const handler = src.slice(at, at + 900);
    expect(handler).toContain('window.open("", "_blank")');
    expect(handler).toContain("submitChatOptions");
    expect(handler).toContain("state.userId");
    expect(handler).toContain("currentChatOptQuestion(state)");
    // A conflict/queued/done state has no single primary action left to stand for.
    expect(handler).toContain("state.conflict");
    expect(handler).toContain("state.queuedUrl");
  });

  test("a suggestion chip FILLS the question box and never submits", async () => {
    // The `desc` prefill in #420 is the cautionary case: one click from "a
    // sentence the page wrote about itself" to "the reader's own question, sent".
    const src = await optionsSrc();
    const at = src.indexOf("CHAT_OPT_SUGGEST_ATTR + \"]\")) {");
    expect(at).toBeGreaterThan(-1);
    const branch = src.slice(at, at + 1600);
    expect(branch).toContain("chatOpt.question = q");
    expect(branch).toContain("chatOpt.dirty = true");
    // No CALL to the submitter (the prose above it names the function deliberately).
    expect(branch).not.toContain("submitChatOptions(");
    // Inert while a submit is in flight: a 409's "Send there →" is a SECOND submit
    // that re-reads the question, so a chip clicked mid-flight silently swapped the
    // question that then went into the EXISTING thread.
    expect(branch).toContain("!chatOpt.sending");
  });

  test("a thread-name chip clears the collision it was chosen against", async () => {
    // The 409 was against the OLD name; a foot still offering "Send there →" would
    // post a thread id the new name has nothing to do with.
    const src = await optionsSrc();
    const at = src.indexOf("CHAT_OPT_NAME_CHIP_ATTR + \"]\")) {");
    expect(at).toBeGreaterThan(-1);
    const branch = src.slice(at, at + 900);
    expect(branch).toContain("chatOpt.threadName =");
    expect(branch).toContain("chatOpt.conflict = undefined");
    expect(branch).toContain("chatOpt.queuedUrl = undefined");
  });

  test("the dialog is centred with a scrim — no anchor maths left", async () => {
    const body = fnBody(await optionsSrc(), "renderChatOptions");
    expect(body).toContain("wikiChatOptScrim");
    expect(body).toContain('setAttribute("aria-modal", "true")');
    // The anchored-popover positioning is gone, along with the clamping it needed.
    expect(body).not.toContain("getBoundingClientRect");
    expect(body).not.toContain("panel.style.top");
    // …and the scrim is removed with the panel, or it would swallow every click.
    expect(fnBody(await optionsSrc(), "closeChatOptions")).toContain("wikiChatOptScrim");
  });

  test("navigating the pane closes an article popover, and clears the open page", async () => {
    const src = await browserSrc();
    // It must run BEFORE `currentArticle` is re-stamped — the decision compares
    // the popover's page against the incoming one.
    const crumb = fnBody(src, "renderBreadcrumb");
    expect(crumb).toContain("closeChatOptionsIfNavigatingAway(m.relPath)");
    expect(crumb.indexOf("closeChatOptionsIfNavigatingAway")).toBeLessThan(
      crumb.indexOf("currentArticle = m"),
    );
    // …and with no page open there is nothing for Discuss to act on.
    expect(fnBody(src, "hideBreadcrumb")).toContain("currentArticle = null");
    // The seam is a one-line wrapper over the pure decision, which reads the
    // dialog state the shell no longer holds.
    const seam = fnBody(await optionsSrc(), "closeChatOptionsIfNavigatingAway");
    expect(seam).toContain("shouldCloseArticleChatOnNavigate(chatOpt, relPath)");
    expect(seam).toContain("closeChatOptions()");
  });

  test("a nameTaken 409 offers no Send-there at all", async () => {
    const body = fnBody(await optionsSrc(), "submitChatOptions");
    const at = body.indexOf("data.nameTaken");
    expect(at).toBeGreaterThan(-1);
    const branch = body.slice(at, at + 700);
    expect(branch).toContain("nameTaken: true");
    // The thread id is deliberately NOT carried: there is no thread to send to.
    expect(branch).toContain('existingThreadId: ""');
    expect(branch).toContain("conflictStatusLine(typedName, state.mode, true)");
    // …and it is decided BEFORE the ordinary threadExists branch.
    expect(at).toBeLessThan(body.indexOf("data.threadExists"));
  });

  // The click delegate's order against `initChatOptions` used to be pinned here
  // by source position; it is now asserted on the listeners `boot()` actually
  // registers, in `src/dashboard/views/wiki-boot/wiki-shell-boot.test.ts`.

  test("the shell wires every port member to its real binding", async () => {
    // The port is six callbacks to module-scoped `let`s (the shell's, the Ask
    // controller's since C4, the article controller's since C5) the dialog can no longer reach. Each one has an inert default (`() => null`, `() => []`, a rejected
    // POST), so a member wired to the WRONG `let` degrades SILENTLY: the
    // suggestion chips lose the page's outgoing links, the "Continue …" chip loses
    // the session, the escalate bar stops repainting — and tsc sees a well-typed
    // object. (A member DROPPED from the literal is caught by tsc: all six are
    // required on `ChatOptionsDeps`. The mis-wire is the silent half this pins.)
    const src = await browserSrc();
    const at = src.indexOf("initChatOptions({");
    expect(at).toBeGreaterThan(-1);
    const literal = src.slice(at, src.indexOf("});", at));
    // The two turn getters are the Ask controller's (C4): the shell passes them
    // through, and each must return its own `let` there.
    expect(literal).toMatch(/getShownTurn:\s*(getAskShownTurn\b|\(\)\s*=>\s*getAskShownTurn\(\))/);
    expect(literal).toMatch(/getAskTurns(\s*,|:\s*(getAskTurns\b|\(\)\s*=>\s*getAskTurns\(\)))/);
    const ask = await srcOf("wiki-ask-controller.ts");
    // The WHOLE body, up to its closing brace: a substring pin let a getter that
    // returns another turn first (`if (i > 0) return askTurns[i - 1];`) through.
    const wholeFn = (name: string) => {
      const f = fnBody(ask, name);
      return f.slice(0, f.indexOf("\n}") + 2).trim();
    };
    expect(wholeFn("getAskShownTurn")).toMatch(/^export function getAskShownTurn\(\): AskTurn \| null \{\s*return askShownTurn;\s*\}$/);
    expect(wholeFn("getAskTurns")).toMatch(/^export function getAskTurns\(\): AskTurn\[\] \{\s*return askTurns;\s*\}$/);
    expect(literal).toMatch(/getCurrentArticle:\s*\(\)\s*=>\s*currentArticle\b/);
    // The outgoing titles are the article controller's (C5), passed through the
    // same way, and its getter must return its own `let`.
    expect(literal).toMatch(/getOutgoingTitles:\s*(getCurrentOutgoingTitles\b|\(\)\s*=>\s*getCurrentOutgoingTitles\(\))/);
    const article = await srcOf("wiki-article-controller.ts");
    const getter = fnBody(article, "getCurrentOutgoingTitles");
    expect(getter.slice(0, getter.indexOf("\n}") + 2).trim()).toMatch(
      /^export function getCurrentOutgoingTitles\(\): string\[\] \{\s*return currentOutgoingTitles;\s*\}$/,
    );
    // The last two are the Ask controller's exports (C4), which the shell
    // imports and passes by shorthand.
    expect(literal).toMatch(/postAskChat(,|:\s*postAskChat\b)/);
    expect(literal).toMatch(/refreshChatEscalateBar(,|:\s*refreshChatEscalateBar\b)/);
  });

  test("the shell's controller ports (Ask, menus, article, series) wire every member to its real binding", async () => {
    // Same silent half as the test above, for four port builders. No member of
    // AskTurnPort, MenusDeps, ArticlePort or SeriesPort is optional, so tsc
    // already fails on a dropped one. What it cannot see is a member wired to
    // another binding of the same type: a no-op stub, the wrong `let`, a value
    // captured once instead of read on each call, or a getter body returning
    // the wrong thing. Each builder's literal must be EXACTLY this member set,
    // one member per line, shorthand pinned as shorthand and each getter's
    // body pinned as text.
    const src = await browserSrc();
    const members = (name: string): string[] => {
      const body = fnBody(src, name);
      const open = body.indexOf("return {\n");
      const close = body.indexOf("\n  };\n}");
      expect(open).toBeGreaterThan(-1);
      expect(close).toBeGreaterThan(open);
      return body
        .slice(open + "return {\n".length, close)
        .split("\n")
        .map((l) => l.trim().replace(/,$/, "").replace(/\s+/g, " "))
        .filter((l) => l !== "")
        .sort();
    };
    const expected: Record<string, string[]> = {
      askDeps: ["WIKI: () => WIKI", "switchConnTab", "reloadPageInPlace"],
      menusDeps: [
        "WIKI: () => WIKI",
        "allPages: () => allPages",
        "workFacts: () => workFacts",
        "seriesMenuOpener",
        "postSeriesWrite: getPostSeriesWrite",
        "withWiki",
        "closeSeriesMenu",
        "seriesBaseHash",
        "openPageAtLoad",
        "adoptOwnSeriesHashes",
        "refreshAfterSeriesWrite",
      ],
      articleDeps: [
        "WIKI: () => WIKI",
        "WIKI_ROOT: () => WIKI_ROOT",
        "allPages: () => allPages",
        "currentRelPath: () => currentRelPath",
        "currentArticle: () => currentArticle",
        "typeOrder: () => typeOrder",
        "typeLabel",
        "workedGate: () => workedGate",
        "workedAxisOn: () => workedAxisOn",
        "jiraKeys: () => jiraKeys",
        "trackerLabels: () => trackerLabels",
        "withWiki",
        "recencyNow",
        "repaintHeadCard",
        "pageMarksIssues: adoptPageMarkIssues",
      ],
      seriesDeps: [
        "WIKI: () => WIKI",
        "allPages: () => allPages",
        "currentRelPath: () => currentRelPath",
        "withWiki",
        "recencyNow",
        "requestPagesAwaited",
        "seriesStripHtml",
        "openPageAtLoad",
        "adoptOwnSeriesHashes",
      ],
    };
    for (const [name, want] of Object.entries(expected)) {
      expect({ name, members: members(name) }).toEqual({ name, members: [...want].sort() });
    }
    // The two getters the menus port relays live in the series controller:
    // each must return its own live state, whole body.
    const series = await srcOf("wiki-series-controller.ts");
    const wholeFn = (name: string) => {
      const f = fnBody(series, name);
      return f.slice(0, f.indexOf("\n}") + 2).trim();
    };
    expect(wholeFn("getPostSeriesWrite")).toMatch(/^export function getPostSeriesWrite\(\): SeriesPoster \{\s*return postSeriesWrite;\s*\}$/);
    expect(wholeFn("seriesMenuOpener")).toMatch(
      /^export function seriesMenuOpener\(\): HTMLElement \| null \{\s*return seriesMenu\?\.opener \?\? null;\s*\}$/,
    );
  });
});
