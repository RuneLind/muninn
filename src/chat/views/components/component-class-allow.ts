/**
 * The class names the chat sanitizer lets through.
 *
 * Its own module, and dependency-free, for one reason: `sanitizeHtml` lives in
 * `web-format-browser.ts`, which is a `Bun.build` ENTRYPOINT whose last line is
 * `Object.assign(globalThis, …)`. Importing that file from a `bun test` to read
 * this set defines six browser globals in the test process — `sanitizeHtml`
 * among them, a DOM-dependent function on `globalThis` in a DOM-less runner.
 * Measured, and harmless today; it is still not a side effect a unit test should
 * pay for reading a `Set` of strings.
 *
 * ⚠️ **`classIsComponent` requires EVERY token to be listed.** The sanitizer
 * strips the whole `class` attribute unless every space-separated token is in
 * here, so a two-token class needs both — `code-tabs-tab is-active` is why
 * `is-active` is a member. That rule is what makes
 * `componentClassAllowCoversOwnChrome` (`code-block-chrome.test.ts`) derive its
 * check from the RENDERED markup rather than from the `COMPONENT_FENCE_CHROME`
 * selector string: a selector naming one token of a two-token class would pass a
 * string check and still be stripped in the browser.
 */

import { HIGHLIGHT_TOKEN_CLASSES } from "../../../format/highlight.ts";

/**
 * Class names emitted by the component renderers. `class` is normally stripped
 * from every tag but `code`; these are preserved so component styling survives.
 */
export const COMPONENT_CLASS_ALLOW = new Set([
  "callout", "callout-info", "callout-warn", "callout-good", "callout-bad",
  "callout-title", "callout-body",
  "verdict", "verdict-yes", "verdict-no", "verdict-default",
  "pill", "pill-rec", "pill-warn",
  "figure", "figure-body", "caption", "fileref", "tablewrap",
  // `<Embed>` — the fallback line only; the iframe exists in the wiki reader alone.
  "embed", "embed-invalid", "embed-fallback",
  // CodeTabs markup — kept so the enhancer can find/switch tabs and the CSS
  // applies. (The other tier-1 blocks render as unstyled-but-present markup in
  // the chat re-render, matching the Meter precedent.)
  "code-tabs", "code-tabs-bar", "code-tabs-tab", "code-tabs-panels",
  "code-tabs-panel", "code-tabs-fallback", "code-tab-standalone", "code-tab-label",
  "is-active",
  // ⚠️ `annotated-code` and `filetree` are here for BEHAVIOR, not styling, and
  // that changed with #494: `shouldEnhanceFence` skips a fence whose
  // `closest(OWN_CHROME)` matches one of `COMPONENT_FENCE_CHROME`'s selectors,
  // and `closest` reads the CLASS. Stripped here, the selector can never match
  // in chat, so an `<AnnotatedCode>`/`<FileTree>` answer grows a `.fence-bar`
  // stacked inside the component's own header — the exact doubled bar that
  // Record exists to prevent, on the one surface its unit tests cannot see.
  // (`code-tabs`/`code-tab-standalone`, the other two selectors, were already
  // allowlisted for the tab wiring and were never exposed.) The inner classes
  // ride along so the block is not left unstyled once it is left unwrapped —
  // `annotated-code-file` included, which the first cut of this list dropped:
  // with the outer box styled and the filename header not, a `<AnnotatedCode
  // file="…">` answer rendered its filename as bare body text flush above the
  // code, i.e. WORSE than the uniformly-unstyled block it replaced.
  "annotated-code", "annotated-code-file", "annotated-code-panel",
  "annotated-code-notes", "filetree",
  // Fact-check annotation (`<Fact>` marks + the collapsed `<FactCheck>` appendix).
  // `fc-chip-label` in particular is load-bearing: it is the visually-hidden
  // screen-reader label, so a stripped class turns "Claim 1 — confirmed" into
  // visible prose in the middle of the paragraph.
  "fc-mark", "fc-mark-block", "fc-mark-ok", "fc-mark-warn", "fc-mark-bad", "fc-mark-unknown",
  "fc-chip", "fc-chip-ok", "fc-chip-warn", "fc-chip-bad", "fc-chip-unknown", "fc-chip-label",
  "fc-block", "fc-block-body", "fc-strip", "fc-strip-lead",
  "fc-count", "fc-count-ok", "fc-count-warn", "fc-count-bad", "fc-claim",
  // `<Fold>` — a `details` whose body is ordinary prose. `fold-heading-dup` is
  // the one that carries behaviour rather than looks: it is the ONLY thing
  // hiding the section heading a fold's title repeats, so a stripped class
  // renders the same words twice in chat and once in the reader.
  "fold", "fold-body", "fold-heading-dup", "fold-summary", "fold-label-default",
  // `<Callout resolved>` and `<Historic>`: wiki-authoring blocks, outside the
  // model vocabulary, but chat renders any markdown that reaches it (a pasted
  // page, a `/research` answer quoting one), and a stripped class drops the
  // dimming or leaves the resolved row unstyled.
  "callout-resolved", "callout-resolved-row", "callout-resolved-mark",
  "callout-resolved-date", "callout-resolved-sep", "callout-resolved-title",
  "historic", "historic-stamp", "historic-mark", "historic-since", "historic-note",
  "historic-body",
  // `<NextMoves>` / `<Lane>`: same reason. Chat renders the lane grid (without
  // the reader's age chips, which are a client enhancer the chat does not run).
  "next-moves", "nm-intro", "nm-grid", "nm-lane", "nm-you", "nm-waiting", "nm-draft", "nm-blocked",
  "nm-kind-unknown", "nm-head", "nm-who", "nm-count", "nm-since", "nm-since-raw", "nm-body",
  "nm-cols-1", "nm-cols-2", "nm-cols-3", "nm-cols-auto", "nm-strips",
  // `<Query>`: same reason. Chat has no file reader, so its cards say the
  // result is not loaded here.
  "query", "query-head", "query-title", "query-id", "query-question", "query-answer",
  "query-meta", "query-run", "query-uses", "query-use", "query-body", "query-result",
  "query-result-head", "query-rows", "query-table-wrap", "query-table", "query-truncated",
  "query-unavailable", "query-warning", "query-sql", "query-sql-body",
  // `<CaseBoard>` and `<DeltaTable>`: same reason. Chat has no file reader, so
  // a board and a `src=` table say they are not loaded here; a pipe-table
  // DeltaTable renders whole.
  "caseboard", "cb-strip", "cb-count", "cb-n", "cb-sep", "cb-unavailable", "cb-truncated", "cb-warning",
  "cb-group", "cb-row", "cb-id", "cb-pill", "cb-hold", "cb-wait", "cb-wrong", "cb-none", "cb-ok", "cb-unknown",
  "cb-count-hold", "cb-count-wait", "cb-count-wrong", "cb-count-none", "cb-count-ok", "cb-count-unknown",
  "cb-owner", "cb-note", "cb-refs", "cb-ref",
  // `<Diagram>`: chat prints its not-loaded line.
  "dgm-unavailable",
  // `<Steps>`: chat prints its list and its not-loaded line.
  "stp-unavailable",
  // `<SystemMap>`: no class. Chat prints the edge table as a plain table; only
  // the wiki reader's page render draws the map (`systemMapView`).
  // `<Story>`: no class. Chat prints its two tables; only the wiki reader's
  // page render draws it (`storyView`).
  // `<TryRule>`: no class. Chat prints its two tables; only the wiki reader's
  // page render draws it (`tryRuleView`).
  // `<Check>`: no class. Chat renders nothing for it; only the wiki reader
  // emits its empty `step-check` slot.
  "delta-table", "dt-better-lower", "dt-better-higher", "dt-body", "dt-wrap", "dt-table", "dt-run",
  "dt-delta", "dt-delta-runs", "dt-abs", "dt-pct", "dt-good", "dt-bad", "dt-flat", "dt-none",
  "dt-unavailable", "dt-note", "dt-warning", "dt-truncated", "dt-mark", "dt-delta-dir", "dt-overflow",
  // `<Tldr>`, `<Timeline>`, `<DecisionLog>`, `<RunChecklist>`: same reason.
  "tldr", "tldr-label", "tldr-body", "gtl", "gtl-list", "gtl-item", "gtl-dated", "gtl-undated",
  "gtl-date", "gtl-text", "decision-log", "dl-list", "dl-item", "dl-dim", "dl-noid", "dl-id", "dl-text",
  "dl-first", "dl-rest",
  // `<More>` and `<StatusRows>` (the report-page top).
  "tldr-more", "tldr-more-body", "status-rows", "sr-grid", "sr-row", "sr-label", "sr-value", "sr-sep",
  "sr-state", "sr-good", "sr-warn", "sr-muted", "sr-info",
  "run-checklist", "rc-head", "rc-count", "rc-row", "rc-command", "rc-expect", "rc-stop", "rc-label",
  "rc-value",
  // `<PageChain>`: chat gets the titled list; only the wiki reader paints the path.
  "page-chain", "pc-title", "pc-list", "pc-item",
  // `<Question>`: chat gets the plain bordered question (no wiki, no state).
  "question", "question-plain", "q-head", "q-label", "q-id", "q-body",
  // The empty places the chat fills with source marks (`formatAnswerHtml`).
  "src-slot",
  // Syntax highlighting. Imported from the module that EMITS them rather than
  // retyped: a `tok-*` class added there and forgotten here renders colorless
  // in chat while looking perfect in /wiki — a bug visible on one surface only.
  ...HIGHLIGHT_TOKEN_CLASSES,
]);
