/// <reference lib="dom" />
/**
 * Client half of `MUNINN_WIKI_READONLY` — makes a readonly instance fail
 * LEGIBLY instead of at a 403 the reader only discovers after clicking.
 *
 * The server is the authority (the two write seams + the route guards); this is
 * presentation. It is deliberately NOT a per-render `disabled` sweep: the
 * gardener strip and the reader's answer pane replace their innerHTML on every
 * poll, SSE event and turn switch, so any state written into a button is gone by
 * the next paint. Instead it does two render-independent things:
 *
 *   1. Stamps `wiki-readonly` on `<body>` — the page's CSS dims the mutation
 *      controls, which survives every re-render because it is a selector.
 *   2. Installs ONE capture-phase click listener that cancels a click on a
 *      mutation control and states why.
 *
 * The selectors are the SAME attributes the real delegated handlers key on
 * (`data-action`, `data-backlog-action`, `data-doc-action`, the write-action ids),
 * so the guard cannot drift from the handlers by naming something else.
 */

/**
 * Controls that would POST to a route the readonly guard 403s.
 *
 * Deliberately ABSENT, and each for its own reason:
 *   - `[data-action="reject"]` — a DB status flip that mutates no wiki, and the
 *     server leaves it unguarded on purpose.
 *   - the inspector's `data-inspect-bucket` filters and its `close`/`more`
 *     controls — pure reads/pagination (only its `bulk-dismiss` verb writes).
 *   - `[data-backlog-action="cancel"]` — the confirm PANEL's close button (not
 *     the drain's `cancel-run`); blocking it would strand the panel open.
 */
export const WIKI_READONLY_BLOCKED_SELECTOR = [
  '[data-action="approve"]',
  // The gate's section Approve all: N single approves. Its Reject all stays
  // open, like the single reject it repeats.
  '[data-batch-action="approve"]',
  // Redraft persists a replacement proposal; the route refuses it like the
  // drafting verbs.
  '[data-action="redraft"]',
  // The shelf's Undo: it takes a page out of the wiki.
  '[data-shelf="undo"]',
  '[data-shelf="remove"]',
  // The lint GROUP verbs. Both are listed, unlike the single-row pair: a group
  // Dismiss is not the DB status flip `[data-action="reject"]` is — it is a
  // permanent, un-undoable decision (the `rejected` rows ARE the skip list) about
  // a wiki this instance may not write, and the server refuses it.
  "[data-group-action]",
  // "Propose fixes" — seeds the review gate with rows only the write owner can
  // apply; the route 403s.
  "#lintPropose",
  // The SERIES editor's two openers (the rail/related `⋯` and the reader
  // header's `edit series`). Both are already ABSENT on a read-only instance and
  // on a read-only root — the reader (the rail `⋯` in `wiki-rail-controller.ts`, the related `⋯` in `wiki-article-controller.ts`, the header in `wiki-browser.ts`) renders neither, which is the "no
  // dead controls" rule and what the acceptance asserts — so these entries are
  // the BACKSTOP for anything painted before the flags are read. They are in
  // this list and NOT in the egress one below although they must also be dead on
  // a read-only ROOT: `wikiBlockedSelectorFor(false, true)` installs THIS list
  // too, so the click guard already covers both flags, and the egress list is by
  // its own definition the non-write family (putting a write control there would
  // dim it on the read-only INSTANCE for the wrong reason).
  "[data-series-menu]",
  "[data-series-edit]",
  // Save as series (the Work threads' group ⋯, plan
  // `muninn-wiki-work-thread-grouping`): absent on a read-only wiki, listed as
  // the same backstop. NOT the focus row's own ⋯ (`data-thread-row-menu`) or a
  // card's ⋯: splits and kept-apart threads are browser-local and write nothing.
  "[data-work-save-series]",
  // Connections' Link and Link all — absent wherever `stampable` is false, which
  // both read-only mechanisms make it; listed as the same backstop.
  "[data-issue-link]",
  "[data-issue-link-all]",
  // Backlog drain: opening the confirm panel is blocked too — every action
  // inside it is refused, so the panel is a dead end on a readonly instance.
  '[data-backlog-action="confirm"]',
  '[data-backlog-action="run"]',
  '[data-backlog-action="cancel-run"]',
  '[data-backlog-action="reset"]',
  '[data-backlog-action="reset-dismissed"]',
  '[data-backlog-action="recover"]',
  '[data-backlog-action="dismiss"]',
  // "Run gardener now" — POSTs the watcher trigger, which the readonly guard
  // refuses for wiki-drafting watcher types.
  '[data-backlog-action="run-watcher"]',
  '[data-backlog-action="source-draft"]',
  '[data-doc-action="draft"]',
  '[data-doc-action="rename-draft"]',
  '[data-doc-action="dismiss"]',
  '[data-doc-action="undismiss"]',
  '[data-doc-action="delete"]',
  '[data-inspect-action="bulk-dismiss"]',
  "#wikiFactcheckAppendBtn",
  "#wikiFactcheckIntegrateBtn",
  // The STALE tab's Still true / Not a status: a verdict row the routes
  // refuse on a read-only instance and root. On the instance the whole tab is
  // hidden (WIKI_READONLY_INSTANCE_HIDDEN_SELECTOR); this is the backstop.
  "[data-stale-verdict]",
  // PR 3's Apply (a page write) and Send to Gardener (a proposal row): both
  // routes refuse on a read-only instance and root.
  "[data-stale-apply]",
  "[data-stale-send]",
  // Done on a `you`-lane step and its preview's Remove: a page write the route
  // refuses on a read-only instance and root. Not the preview's Cancel.
  "[data-step-done]",
  "[data-step-done-confirm]",
  // «Remove N checked» on a lane and its preview's Remove: the same route's list form.
  "[data-step-done-all]",
  "[data-step-done-all-confirm]",
  // Discuss P4's Apply: a page write the route refuses on a read-only instance and root.
  "[data-discuss-apply]",
  "#wikiFcIntAccept",
  ".wiki-atlas-cdraft",
  // The Sync tab's Run now (status-loop PR 2): the status run and the work map's
  // ↻ refuse a read-only instance and root. The row offers no button where its
  // gates fail; this is the backstop.
  "[data-src-run]",
  // The Status tab's Still right and Set status (status-loop PR 3): page writes
  // the route refuses on a read-only instance and root; rendered disabled there.
  "[data-st-still]",
  "[data-st-set]",
].join(",");

/**
 * Controls that reach a route the PER-WIKI guard 403s but the instance flag does
 * not: the egress family — anything that spends a model call, reaches the live
 * web, or seeds a chat thread from this wiki's pages. They are NOT write
 * controls, which is exactly why they are a separate list: adding them to the
 * set above would dim 📤 Share and 🔎 Fact check on the read-only INSTANCE too,
 * where the server happily serves both.
 *
 * The ids are the ones the real delegated handlers key on (`wiki-browser.ts`'s
 * breadcrumb + answer-pane wiring, `SHARE_BTN_ID`, `DISCUSS_ARTICLE_BTN_ID`,
 * `DECLINE_CHAT_BTN_ID`), so the two cannot drift by naming something else.
 */
export const WIKI_READONLY_EGRESS_SELECTOR = [
  // The selection menu's model actions (Discuss v2 PR 5): its bar keeps the
  // two ids, and `data-selact` covers the bar and the right-click menu alike.
  "#wikiExplainBtn",
  "#wikiFactcheckBtn",
  '[data-selact="explain"]',
  '[data-selact="factcheck"]',
  '[data-selact="follow"]',
  // Not the handoff's item (`[data-selact="handoff"]`, Discuss v3 P1): Copy
  // prompt calls no model, and «Ask here» is blocked inside its panel.
  // Breadcrumb article actions.
  "#wikiFactcheckArticleBtn",
  "#wikiDiscussBtn",
  "#wikiShareBtn",
  // Ask rail + in-pane answer actions.
  "#wikiAskBtn",
  "#wikiNewChatBtn",
  "#wikiFollowupBtn",
  "#wikiRememberBtn",
  "#wikiChatEscBtn",
  "#wikiChatEscNewBtn",
  "#wikiChatEscOptBtn",
  "#wikiChatDeclineBtn",
  // Connections' Draft plan opens the Discuss dialog.
  "[data-draft-plan]",
  // Fact-check claim retry (row ↻ + the batch bar).
  "[data-claim-retry-btn]",
  // The STALE tab's Check: model calls over the wiki's pages.
  "[data-stale-check]",
  "#wikiClaimRetryAll",
  // P1's panel's «Ask here» and «Continue in Claude Code» (the Discuss tab
  // that also had them was retired in Discuss v3 P6) — the route refuses a
  // read-only wiki, and the agent is never offered on one; these are the backstop.
  '[data-handoff="ask-here"]',
  "[data-discuss-continue]",
  // Discuss v3 P2: an inline card's follow-up box (its input's Enter submits).
  "[data-sel-followup-send]",
  "[data-sel-followup-input]",
  // Discuss v3 P3: the card's «✎ Put this in the page» and an overtaken edit's «Ask again» (Edit turns).
  "[data-sel-put]",
  "[data-sel-ask-again]",
  // P4's «Change the wording»: it fills the box for a turn the route refuses here.
  "[data-discuss-reword]",
  // P4's «Preview again» / «Check again»: a preview request to the apply route.
  "[data-discuss-repreview]",
  // «Walk me through» on a section heading. The reader renders none on a
  // read-only wiki or under the read slice; this is the backstop.
  "[data-walkthrough-btn]",
  // The two text inputs whose Enter key is itself an egress trigger. They are in
  // the SELECTOR (not only in the disable list below) because `disabled` is a
  // per-render property and the follow-up bar is re-rendered on every turn
  // switch, SSE terminal event and repaint — a body-class selector is the only
  // half that survives all of them.
  "#wikiAskInput",
  "#wikiFollowupInput",
].join(",");

/** The Stale check's counts outside the STALE tab (PR 2b): the article pill,
 *  the rail badge, the home line and the home's Stale tab. The client renders
 *  none of them where the tab is absent; these hide any that a render left. */
export const STALE_COUNT_SURFACES: readonly string[] = ["#wikiStalePill", ".wiki-stale-rail", "#wikiStaleHome", '.wiki-tab[data-tab="stale"]'];

/**
 * Surfaces HIDDEN, not dimmed, on a read-only INSTANCE (D25 of plan
 * muninn-wiki-drift-check): the mini shows no stale marks or counts, because
 * only the write owner runs the confirm loop, so its counts would read every
 * hit as unconfirmed. Hidden through the `wiki-readonly-instance` body class,
 * which {@link installWikiReadonlyGuard} stamps for the instance flag only — a
 * read-only ROOT on a writable instance keeps the tab (its buckets are free;
 * Check and the verdict buttons are dimmed and blocked by the lists above).
 */
export const WIKI_READONLY_INSTANCE_HIDDEN_SELECTOR = ['[data-conntab="stale"]', "#staleBody", ...STALE_COUNT_SURFACES].join(",");

/** The body class for {@link WIKI_READONLY_INSTANCE_HIDDEN_SELECTOR}. */
export const WIKI_READONLY_INSTANCE_CLASS = "wiki-readonly-instance";

/**
 * The egress controls that are activated from a **`mousedown`** delegate
 * (the selection menu's actions in `wiki-selection-menu.ts` and the whole-page
 * Fact check in `wiki-browser.ts` — mousedown so `preventDefault` can keep the
 * text selection alive), i.e. the ones that had already spent the call by the time a click
 * listener ran. They are the ONLY controls whose mousedown the guard cancels.
 *
 * **Why this is not just `WIKI_READONLY_BLOCKED_SELECTOR`.** The cancel ends in
 * `stopImmediatePropagation()`, and `wiki-browser.ts` owns a bubble-phase
 * `mousedown` delegate on `document` whose fall-through dismisses the Explain
 * button. Cancelling the mousedown of a control that is activated on CLICK
 * therefore buys nothing (the click cancel already refuses it) and costs that
 * delegate its event — the Explain button then stays on screen for the rest of
 * the session.
 */
export const WIKI_READONLY_MOUSEDOWN_SELECTOR = [
  "#wikiExplainBtn",
  "#wikiFactcheckBtn",
  '[data-selact="explain"]',
  '[data-selact="factcheck"]',
  '[data-selact="follow"]',
  "#wikiFactcheckArticleBtn",
].join(",");

/**
 * The listeners actually installed, given the two independent flags. Pure, so
 * the whole set is unit-testable without a DOM.
 *
 * `click` ALONE is not enough for a read-only WIKI — three egress controls fire
 * from `mousedown` and two from `keydown` — but it is EXACTLY enough for a
 * read-only INSTANCE, whose blocked set is click-activated write controls only.
 * That asymmetry is the point: the instance plan must stay byte-identical to
 * what shipped before `WIKI_READONLY_ROOTS` existed, because every extra
 * capture-phase cancel steals an event from a delegate on the same node.
 */
export function wikiReadonlyGuardPlan(
  instance: boolean,
  wiki: boolean,
): { type: "mousedown" | "click" | "keydown"; selector: string }[] {
  const plan: { type: "mousedown" | "click" | "keydown"; selector: string }[] = [];
  if (wiki) plan.push({ type: "mousedown", selector: WIKI_READONLY_MOUSEDOWN_SELECTOR });
  const click = wikiBlockedSelectorFor(instance, wiki);
  if (click) plan.push({ type: "click", selector: click });
  if (wiki) plan.push({ type: "keydown", selector: WIKI_READONLY_KEYDOWN_SELECTOR });
  return plan;
}

/**
 * Does this key ACTIVATE a control? Enter and Space are the two the platform
 * gives a button for free, and Enter is what the Ask/follow-up inputs bind. `" "`
 * is the modern spelling, `"Spacebar"` the legacy one some IMEs still emit.
 *
 * Every other key is let through deliberately: cancelling Tab would trap focus,
 * and cancelling character keys on an input the reader may still want to select
 * text in buys nothing — the activation is what spends the model call.
 */
export function wikiReadonlyKeyActivates(key: string): boolean {
  return key === "Enter" || key === " " || key === "Spacebar";
}

/**
 * Inputs that get `disabled` + a read-only placeholder under
 * `body.wiki-readonly-wiki`. The cancelled keydown above already stops the
 * submit; this is what makes the box LOOK like what it is instead of accepting
 * a question it will silently refuse to send.
 *
 * Kept as exported data (not a literal inside the installer) so the render-side
 * copies — the server-rendered `#wikiAskInput` and the client-rendered follow-up
 * bar, both of which set the same attributes at paint time — can be checked
 * against one list.
 */
export const WIKI_READONLY_DISABLED_INPUTS = ["#wikiAskInput", "#wikiFollowupInput"];

/**
 * The controls reachable from the **keyboard with no pointer event at all**: the
 * two text inputs whose Enter key is itself an egress trigger. A button needs no
 * entry here — Enter/Space on a focused button dispatches a `click`, which the
 * click cancel already refuses. Plus an inline card's follow-up input (Discuss
 * v3 P2), whose Enter submits its form: it is drawn after the guard installs,
 * so it is not in the disabled list.
 */
export const WIKI_READONLY_KEYDOWN_SELECTOR = [...WIKI_READONLY_DISABLED_INPUTS, "[data-sel-followup-input]"].join(",");

/** The placeholder those inputs carry on a read-only wiki. */
export const WIKI_READONLY_INPUT_PLACEHOLDER = "This wiki is read-only — no questions are sent";

/** The Ask-rail hint on a read-only wiki, replacing "Ask a question and this wiki
 *  answers…" — a sentence describing a feature every route here 403s. */
export const WIKI_READONLY_ASK_HINT =
  "Asking is disabled on this wiki — its pages are never sent to a model or to the web.";

/** The one sentence shown when a blocked control is clicked. Mirrors the server's
 *  `WIKI_READONLY_REASON` in substance; kept here so the browser bundle imports
 *  nothing server-side. */
export const WIKI_READONLY_CLIENT_MESSAGE =
  "This muninn instance is wiki-readonly (MUNINN_WIKI_READONLY=1) — wiki page writes happen on the write-owning instance.";

/** The per-wiki counterpart, shown on a wiki listed in `WIKI_READONLY_ROOTS`.
 *  Deliberately a different sentence: the instance one would tell a reader on the
 *  write-OWNING laptop something false about every other wiki on it. */
export const WIKI_READONLY_WIKI_MESSAGE =
  "This wiki is registered read-only (WIKI_READONLY_ROOTS) — muninn only reads it: no writes, no model calls, nothing sent to the web.";

/** The read-only texts on a wiki also listed in `WIKI_MODEL_ROOTS`, where a
 *  bot may send the pages to a model: the sentences above would be false there. muninn's own Ask stays off. */
export const WIKI_MODEL_INPUT_PLACEHOLDER = "Asking here is off";
export const WIKI_MODEL_ASK_HINT =
  "Asking here is off; the bot may send these pages to the model, to search them and to check its own answers";
export const WIKI_MODEL_WIKI_MESSAGE =
  "muninn never writes this wiki; the bot may send its pages to the model, to search them and to check its own answers";

/** Is the page running against a wiki-readonly instance? The flag is injected by
 *  the server render as `window.__WIKI_READONLY__`. */
export function wikiReadonlyFlag(win: unknown = globalThis): boolean {
  return (win as { __WIKI_READONLY__?: unknown })?.__WIKI_READONLY__ === true;
}

/** Is the wiki this page is rendering itself registered read-only? Injected as
 *  `window.__WIKI_READONLY_WIKI__` from the resolved registry entry. Independent
 *  of the instance flag — either, both, or neither can be true. */
export function wikiReadonlyWikiFlag(win: unknown = globalThis): boolean {
  return (win as { __WIKI_READONLY_WIKI__?: unknown })?.__WIKI_READONLY_WIKI__ === true;
}

/** Is Discuss refused on the open wiki? Only on a read-only wiki (no model
 *  calls there); a read-only instance still runs Discuss, it only cannot write.
 *  One rule for the Discuss controls and a Status row's «Ask». */
export function wikiDiscussRefused(win: unknown = globalThis): boolean {
  return wikiReadonlyWikiFlag(win);
}

/** What a refused Discuss send says on the open wiki. The blocked click's sentence
 *  would not say that the question went nowhere. */
export function wikiDiscussRefusedMessage(): string {
  const why = wikiModelAllowedFlag() ? "Only the bot may send its pages to the model." : "No page of it goes to a model.";
  return `Your question was not sent: Discuss is off on this read-only wiki. ${why}`;
}

/** Is the open read-only wiki also in `WIKI_MODEL_ROOTS`? Injected as
 *  `window.__WIKI_MODEL_ALLOWED__`; only ever true beside the per-wiki flag. */
export function wikiModelAllowedFlag(win: unknown = globalThis): boolean {
  return (win as { __WIKI_MODEL_ALLOWED__?: unknown })?.__WIKI_MODEL_ALLOWED__ === true;
}

/** The locked Ask inputs' placeholder for this page. */
export function wikiReadonlyInputPlaceholder(model: boolean = wikiModelAllowedFlag()): string {
  return model ? WIKI_MODEL_INPUT_PLACEHOLDER : WIKI_READONLY_INPUT_PLACEHOLDER;
}

/**
 * May this reader edit a page's series?
 *
 * Both read-only mechanisms refuse the write server-side (`writeWikiPage`'s two
 * guards, plus the route's own `readonlyRefusal`), and this is what keeps the
 * control OFF THE PAGE rather than dimmed: the acceptance for a read-only
 * instance is that the menu is ABSENT, and #557's F2 decision is that a visible
 * control which cannot act is worse than none. The selectors are in both
 * lists in this file as well, as the backstop for anything painted
 * before the flags are read.
 */
export function seriesEditable(): boolean {
  return !wikiReadonlyFlag() && !wikiReadonlyWikiFlag();
}

/**
 * The selector actually installed, given the two independent flags — pure, so
 * the union rule is unit-testable without a DOM.
 *
 * A read-only WIKI blocks the write controls too: every one of them ends in a
 * seam the root-keyed guard refuses. The instance flag alone keeps exactly the
 * set it always had.
 */
export function wikiBlockedSelectorFor(instance: boolean, wiki: boolean): string {
  if (wiki) return WIKI_READONLY_BLOCKED_SELECTOR + "," + WIKI_READONLY_EGRESS_SELECTOR;
  return instance ? WIKI_READONLY_BLOCKED_SELECTOR : "";
}

/** Which sentence explains a blocked click. The per-wiki one wins where both
 *  apply: it is the more specific true statement about the page on screen. */
export function wikiBlockedMessageFor(instance: boolean, wiki: boolean, model = false): string {
  if (wiki) return model ? WIKI_MODEL_WIKI_MESSAGE : WIKI_READONLY_WIKI_MESSAGE;
  return instance ? WIKI_READONLY_CLIENT_MESSAGE : "";
}

/**
 * Does this click target a control the readonly instance would refuse? Pure, so
 * the selector list is unit-testable without a DOM event.
 *
 * The `closest` capability test is load-bearing, not defensive noise: `e.target`
 * is only *usually* an Element (a click dispatched at `document` or a synthetic
 * event can carry a non-Element target), and a capture-phase listener that
 * THROWS never reaches its `preventDefault`. So the test FAILS SOFT — it never
 * throws — and nothing blockable is lost by returning false: a non-Element
 * target carries no mutation control (real clicks on a blocked button retarget
 * to the Element), so the only clicks let through are ones the THROW would have
 * let through anyway.
 */
export function isBlockedByReadonly(
  target: Element | null,
  selector: string = WIKI_READONLY_BLOCKED_SELECTOR,
): boolean {
  if (!selector) return false;
  if (typeof (target as Element | null)?.closest !== "function") return false;
  return !!target?.closest(selector);
}

/**
 * Install the guard. No-op (and no listener) when neither flag is set, so a
 * normal install pays nothing. Idempotent — a second call is ignored, since both
 * bundles on a page would otherwise cancel the same click twice.
 *
 * WHICH listeners is `wikiReadonlyGuardPlan`'s answer, not this function's: a
 * capture-phase cancel ends in `stopImmediatePropagation()`, so every listener
 * installed here is an event taken away from the page's own delegates on the
 * same node. A read-only INSTANCE therefore gets the click cancel alone.
 */
export function installWikiReadonlyGuard(): void {
  const instance = wikiReadonlyFlag();
  const perWiki = wikiReadonlyWikiFlag();
  const plan = wikiReadonlyGuardPlan(instance, perWiki);
  if (plan.length === 0) return;
  const body = document.body;
  if (!body || body.classList.contains("wiki-readonly")) return;
  // Two classes, not one: the dim CSS is selector-scoped per flag, so a
  // read-only INSTANCE does not dim Share / fact check (which it still serves).
  body.classList.add("wiki-readonly");
  if (perWiki) body.classList.add("wiki-readonly-wiki");
  if (instance) body.classList.add(WIKI_READONLY_INSTANCE_CLASS);
  const message = wikiBlockedMessageFor(instance, perWiki, wikiModelAllowedFlag());

  for (const { type, selector } of plan) {
    document.addEventListener(
      type,
      (e) => {
        // A keydown that does not activate anything (Tab, arrows, typing) is
        // none of the guard's business — see `wikiReadonlyKeyActivates`.
        if (type === "keydown" && !wikiReadonlyKeyActivates((e as KeyboardEvent).key)) return;
        if (!isBlockedByReadonly(e.target as Element | null, selector)) return;
        e.preventDefault();
        e.stopPropagation();
        // The handlers are delegated on `document` too, so stopping propagation is
        // not enough on its own — the other listener on the SAME node still runs.
        e.stopImmediatePropagation();
        showReadonlyNote(message);
      },
      true,
    );
  }
  if (perWiki) applyWikiReadonlyInputLocks();
}

/**
 * Disable the Ask / follow-up inputs and restate why in their placeholder.
 * Idempotent, and safe to call when the page has neither.
 *
 * Exported because the follow-up bar is re-rendered from `askFollowupHtml` on
 * every repaint, which would resurrect an enabled input — that render sets the
 * same two attributes itself, and this call is the boot-time and belt-and-braces
 * half for anything painted before (or outside) it.
 */
export function applyWikiReadonlyInputLocks(): void {
  for (const sel of WIKI_READONLY_DISABLED_INPUTS) {
    const el = document.querySelector(sel) as (HTMLInputElement | HTMLTextAreaElement) | null;
    if (!el) continue;
    el.disabled = true;
    el.placeholder = wikiReadonlyInputPlaceholder();
  }
}

/** A single transient toast — one node, reused, so repeated clicks don't stack. */
function showReadonlyNote(message: string = WIKI_READONLY_CLIENT_MESSAGE): void {
  let el = document.getElementById("wikiReadonlyNote");
  if (!el) {
    el = document.createElement("div");
    el.id = "wikiReadonlyNote";
    el.lang = "en";
    el.className = "wiki-readonly-note";
    document.body.appendChild(el);
  }
  el.textContent = message;
  el.classList.add("show");
  window.clearTimeout((el as HTMLElement & { _t?: number })._t);
  (el as HTMLElement & { _t?: number })._t = window.setTimeout(
    () => el?.classList.remove("show"),
    6000,
  );
}

/** Styles for the dimmed controls + the toast. Injected by the pages that render
 *  a readonly-capable surface (`/wiki`, `/wiki/gardener`). */
export function wikiReadonlyStyles(): string {
  return `
    body.wiki-readonly ${WIKI_READONLY_BLOCKED_SELECTOR.split(",").join(", body.wiki-readonly ")} {
      opacity: 0.45; cursor: not-allowed; filter: grayscale(0.6);
    }
    body.wiki-readonly-wiki ${WIKI_READONLY_EGRESS_SELECTOR.split(",").join(", body.wiki-readonly-wiki ")} {
      opacity: 0.45; cursor: not-allowed; filter: grayscale(0.6);
    }
    body.${WIKI_READONLY_INSTANCE_CLASS} ${WIKI_READONLY_INSTANCE_HIDDEN_SELECTOR.split(",").join(`, body.${WIKI_READONLY_INSTANCE_CLASS} `)} {
      display: none !important;
    }
    .wiki-readonly-note {
      position: fixed; left: 50%; bottom: 22px; transform: translateX(-50%);
      max-width: 560px; z-index: 200; display: none;
      padding: 10px 14px; border-radius: 8px; font-size: 13px; line-height: 1.45;
      background: var(--bg-surface); color: var(--text-primary);
      border: 1px solid var(--status-warning);
      box-shadow: 0 6px 24px rgba(0,0,0,0.28);
    }
    .wiki-readonly-note.show { display: block; }
  `;
}
