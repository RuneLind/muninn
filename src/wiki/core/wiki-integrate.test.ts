import { test, expect } from "bun:test";
import {
  annotationIndexes,
  carriesFactWrapper,
  editChangedChars,
  factWrapperForms,
  hasIntegrableClaims,
  annotateOnlyWithoutAnchors,
  INTEGRATE_NO_ANCHORS_COPY,
  INTEGRATE_STALE_COPY,
  INTEGRATE_STALE_COPY_EDIT,
  parseFactcheckClaims,
  correctableClaims,
  hasCorrectableClaims,
  integrateBarState,
  appendBlockedByIntegrate,
  editPreviewHtml,
  droppedListHtml,
  integratePreviewHtml,
  buildIntegrateApplyBody,
  selectedChangedChars,
  integrateSuccessCopy,
  INTEGRATE_BODY_MAX,
  validateClaimQuotes,
  claimQuotesFromClaimsEvent,
  CLAIM_QUOTE_MAX,
  CLAIM_QUOTES_TOTAL_MAX,
  type ProposedEdit,
} from "./wiki-integrate.ts";
import { FACTCHECK_MAX_CLAIMS } from "../factcheck-context.ts";

const ANSWER = [
  "Mostly accurate, with one contradicted claim.",
  "",
  "### ✅ Claim 1/3 — Founded in 1998",
  "",
  "Confirmed by the company registry.",
  "",
  "Sources: [example.com](https://example.com/a)",
  "",
  "### ❌ Claim 2/3 — Ships 4M units",
  "",
  "The filing reports 2.1M units.",
  "",
  "Sources: [sec.gov](https://sec.gov/x)",
  "",
  "### ❓ Claim 3/3 — Will double next year",
  "",
  "A prediction — out of scope.",
].join("\n");

test("parseFactcheckClaims splits the answer into per-claim blocks", () => {
  const claims = parseFactcheckClaims(ANSWER);
  expect(claims.map((c) => c.index)).toEqual([1, 2, 3]);
  expect(claims.map((c) => c.verdict)).toEqual(["✅", "❌", "❓"]);
  expect(claims[1]!.title).toBe("Ships 4M units");
  expect(claims[1]!.block).toContain("The filing reports 2.1M units.");
  expect(claims[1]!.block).toContain("sec.gov");
  // The compose lede before the first heading is not part of any block.
  expect(claims[0]!.block).not.toContain("Mostly accurate");
});

test("parseFactcheckClaims returns [] for a malformed answer", () => {
  expect(parseFactcheckClaims("")).toEqual([]);
  expect(parseFactcheckClaims("Just prose, no headings at all.")).toEqual([]);
});

// ── fence detection: CommonMark shape, not "starts with ```" (defect A2) ─────

/** Three claims where claim 1's block opens with a line of INLINE code. Per
 *  CommonMark a backtick fence's info string may not contain a backtick, so this
 *  is not a fence at all — but "any line starting with ```" opened one, and since
 *  nothing ever closed it, claims 2 and 3 vanished from the parse. */
const INLINE_BACKTICK_ANSWER = [
  "Overall: none of the three could be checked.",
  "",
  "### ❓ Claim 1/3 — First",
  "",
  "```code``` is what the page uses.",
  "",
  "Verification timed out after 110s.",
  "",
  "### ❓ Claim 2/3 — Second",
  "",
  "Verification timed out after 110s.",
  "",
  "### ❓ Claim 3/3 — Third",
  "",
  "Verification timed out after 110s.",
].join("\n");

test("a line of inline code is not a fence — it must not swallow later claims", () => {
  expect(parseFactcheckClaims(INLINE_BACKTICK_ANSWER).map((c) => c.index)).toEqual([1, 2, 3]);
});

test("a ≥4-space-indented ``` is indented code, never a fence", () => {
  const indented = [
    "Overall: neither could be checked.",
    "",
    "### ❓ Claim 1/2 — First",
    "",
    "    ```",
    "    indented code, not a fence",
    "",
    "Verification timed out after 110s.",
    "",
    "### ❓ Claim 2/2 — Second",
    "",
    "Verification timed out after 110s.",
  ].join("\n");
  expect(parseFactcheckClaims(indented).map((c) => c.index)).toEqual([1, 2]);
});

test("an UNCLOSED fence is retired to a literal line rather than masking the tail", () => {
  // CommonMark says an unclosed fence runs to EOF. Here that is the runaway-masking
  // bug: one stray opener deletes every claim after it from the parse. A real
  // answer's fences close, so a dangling one is far more likely prose.
  const dangling = [
    "Overall: neither could be checked.",
    "",
    "```",
    "",
    "### ❓ Claim 1/2 — First",
    "",
    "Verification timed out after 110s.",
    "",
    "### ❓ Claim 2/2 — Second",
    "",
    "Verification timed out after 110s.",
  ].join("\n");
  expect(parseFactcheckClaims(dangling).map((c) => c.index)).toEqual([1, 2]);
});

test("a properly CLOSED fence still hides the headings inside it", () => {
  const closed = [
    "### ❓ Claim 1/1 — Only claim",
    "",
    "I was asked to check:",
    "",
    "```",
    "### ✅ Claim 7/9 — quoted, not real",
    "```",
    "",
    "Verification timed out after 110s.",
  ].join("\n");
  expect(parseFactcheckClaims(closed).map((c) => c.index)).toEqual([1]);
  // …and a tilde fence closes only on tildes, with the closer at least as long.
  const tilde = ["~~~~", "### ✅ Claim 7/9 — quoted", "~~~", "### ✅ Claim 8/9 — also quoted", "~~~~"].join("\n");
  expect(parseFactcheckClaims(tilde)).toEqual([]);
});

test("a phantom fence no longer drops the WHOLE quote list", () => {
  // With claims 2 and 3 masked, `known` held one index while three quotes were
  // posted, so the size rule dropped every quote on the run.
  const r = validateClaimQuotes(
    [
      { index: 1, quote: "first" },
      { index: 2, quote: "second" },
      { index: 3, quote: "third" },
    ],
    INLINE_BACKTICK_ANSWER,
  );
  expect(r.quotes.map((q) => q.index)).toEqual([1, 2, 3]);
  expect(r.note).toBeUndefined();
});

test("correctableClaims keeps only ❌ and ⚠️", () => {
  const answer = ANSWER + "\n\n### ⚠ Claim 4/4 — Loosely stated\n\nHedge it.";
  const claims = correctableClaims(answer);
  expect(claims.map((c) => c.index)).toEqual([2, 4]);
  expect(claims.map((c) => c.verdict)).toEqual(["❌", "⚠️"]);
});

// ── Render gate ──────────────────────────────────────────────────────────────

const ALL_CLEAN = [
  "Everything checks out — though one source was ⚠️ slow to load.",
  "",
  "### ✅ Claim 1/2 — Founded in 1998",
  "",
  "Confirmed. A ❌ would be surprising here.",
  "",
  "### ✅ Claim 2/2 — Ships 2.1M units",
  "",
  "Confirmed by the filing.",
].join("\n");

function fcTurn(over: Record<string, unknown> = {}) {
  return {
    kind: "factcheck",
    page: "notes/thing",
    pageType: "note",
    answer: ANSWER,
    bodyLen: 3000,
    ...over,
  };
}

test("hasCorrectableClaims parses claim headings, never a raw substring scan", () => {
  expect(hasCorrectableClaims(ANSWER)).toBe(true);
  // ⚠️ in the lede AND ❌ inside a ✅ claim's reasoning — both must be ignored.
  expect(hasCorrectableClaims(ALL_CLEAN)).toBe(false);
  expect(ALL_CLEAN).toContain("⚠️");
  expect(ALL_CLEAN).toContain("❌");
  expect(hasCorrectableClaims(undefined)).toBe(false);
});

test("integrateBarState: bodyLen over the cap renders the page-too-long state", () => {
  expect(integrateBarState(fcTurn({ bodyLen: INTEGRATE_BODY_MAX }))).toBe("ready");
  expect(integrateBarState(fcTurn({ bodyLen: INTEGRATE_BODY_MAX + 1 }))).toBe("too-long");
});

test("integrateBarState: an ABSENT bodyLen still renders the button (server 400 decides)", () => {
  expect(integrateBarState(fcTurn({ bodyLen: undefined }))).toBe("ready");
});

test("integrateBarState + appendBlockedByIntegrate: the two writes block each other", () => {
  expect(integrateBarState(fcTurn({ wrote: "integrate" }))).toBe("done");
  expect(integrateBarState(fcTurn({ wrote: "append" }))).toBe("blocked-append");
  expect(appendBlockedByIntegrate(fcTurn({ wrote: "integrate" }))).toBe(true);
  expect(appendBlockedByIntegrate(fcTurn({ wrote: "append" }))).toBe(false);
  expect(appendBlockedByIntegrate(fcTurn())).toBe(false);
});

// ── Diff-preview builders ────────────────────────────────────────────────────

function edit(over: Partial<ProposedEdit> = {}): ProposedEdit {
  return {
    claimIndex: 2,
    verdict: "❌",
    old: "Ships 4M units.",
    new: "Ships 2.1M units.",
    reason: "The filing reports 2.1M.",
    start: 100,
    end: 115,
    tier: "exact",
    resolvedText: "Ships 4M units.",
    beforeCtx: "In 2024 the company",
    afterCtx: "across all regions",
    ...over,
  };
}

test("editPreviewHtml diffs resolvedText — the raw span the server will replace", () => {
  // A tier-2 rescue widened the span: the model's `old` is NOT what gets spliced.
  const html = editPreviewHtml(
    edit({ old: "Ships 4M units.", resolvedText: "Ships   4M\nunits.", tier: "collapsed" }),
    0,
    true,
  );
  expect(html).toContain("- Ships   4M");
  expect(html).toContain("- units.");
  expect(html).toContain("+ Ships 2.1M units.");
  expect(html).toContain("collapsed match"); // tier chip
});

test("editPreviewHtml escapes model-supplied text", () => {
  const html = editPreviewHtml(edit({ reason: "<img src=x onerror=1>" }), 0, true);
  expect(html).not.toContain("<img");
  expect(html).toContain("&lt;img");
});

// ── Apply-body construction ──────────────────────────────────────────────────

test("buildIntegrateApplyBody sends only the selected edits, verbatim", () => {
  const a = edit({ claimIndex: 1 });
  const b = edit({ claimIndex: 2 });
  const c = edit({ claimIndex: 3 });
  const body = buildIntegrateApplyBody({
    wiki: "jarvis",
    page: "notes/thing",
    baseHash: "h",
    edits: [a, b, c],
    selected: [true, false, true],
    appendCallout: false,
    answer: ANSWER,
  });
  expect(body!.edits).toEqual([a, c]);
  expect(body!.wiki).toBe("jarvis");
  expect(body!.baseHash).toBe("h");
  expect(body!.appendCallout).toBeUndefined();
  expect(body!.answer).toBeUndefined(); // no callout ⇒ no answer payload
});

test("buildIntegrateApplyBody pairs appendCallout with the answer", () => {
  const body = buildIntegrateApplyBody({
    page: "p",
    baseHash: "h",
    edits: [edit()],
    selected: [true],
    appendCallout: true,
    answer: ANSWER,
  });
  expect(body!.appendCallout).toBe(true);
  expect(body!.answer).toBe(ANSWER);
  // …and never asks for a callout it can't build.
  const noAnswer = buildIntegrateApplyBody({
    page: "p",
    baseHash: "h",
    edits: [edit()],
    selected: [true],
    appendCallout: true,
    answer: "",
  });
  expect(noAnswer!.appendCallout).toBeUndefined();
  expect(noAnswer!.answer).toBeUndefined();
});

test("buildIntegrateApplyBody returns null when nothing is selected", () => {
  expect(
    buildIntegrateApplyBody({
      page: "p",
      baseHash: "h",
      edits: [edit()],
      selected: [false],
      appendCallout: false,
    }),
  ).toBeNull();
});

test("editPreviewHtml guards a non-numeric claimIndex and escapes it", () => {
  const weird = editPreviewHtml(
    { ...edit(), claimIndex: "2<script>" as unknown as number },
    0,
    true,
  );
  expect(weird).not.toContain("<script>");
  expect(weird).not.toContain("wiki-fc-int-claim"); // non-number ⇒ no claim chip at all
  expect(editPreviewHtml(edit({ claimIndex: 2 }), 0, true)).toContain(">Claim 2<");
});

test("editChangedChars never throws on a malformed proposal", () => {
  const broken = { claimIndex: 1, verdict: "❌", reason: "r" } as unknown as ProposedEdit;
  expect(editChangedChars(broken)).toBe(0);
  expect(
    editChangedChars({ ...edit(), resolvedText: undefined, old: undefined as unknown as string }),
  ).toBe("Ships 2.1M units.".length);
  expect(selectedChangedChars([broken], [true])).toBe(0);
});

// ── validateClaimQuotes (PR 2) ───────────────────────────────────────────────
// ANSWER above carries three claim blocks (indexes 1..3).

test("keeps a well-formed, index-aligned quote list", () => {
  const r = validateClaimQuotes(
    [{ index: 2, quote: "Ships 4M units a year." }, { index: 1, quote: "Founded in 1998." }],
    ANSWER,
  );
  expect(r.quotes).toEqual([
    { index: 2, quote: "Ships 4M units a year." },
    { index: 1, quote: "Founded in 1998." },
  ]);
  expect(r.note).toBeUndefined();
});

test("an absent list is not an error and reports nothing", () => {
  expect(validateClaimQuotes(undefined, ANSWER)).toEqual({ quotes: [] });
  expect(validateClaimQuotes(null, ANSWER)).toEqual({ quotes: [] });
});

test("fewer quotes than claims is legitimate (quote is optional at extraction)", () => {
  const r = validateClaimQuotes([{ index: 3, quote: "Will double next year." }], ANSWER);
  expect(r.quotes.length).toBe(1);
  expect(r.note).toBeUndefined();
});

test("drops the WHOLE list when alignment is unknowable — never guesses", () => {
  const cases: unknown[] = [
    "not-a-list",
    [{ index: 1.5, quote: "non-integer" }],
    [{ index: 1, quote: "a" }, { index: 1, quote: "b" }], // duplicate posted index
    [{ index: 1, quote: "a" }, { index: 2, quote: "b" }, { index: 3, quote: "c" }, { index: 3, quote: "d" }],
    [null],
    ["just a string"],
    [{ quote: "no index" }],
  ];
  for (const c of cases) {
    const r = validateClaimQuotes(c, ANSWER);
    expect(r.quotes).toEqual([]);
    expect(typeof r.note).toBe("string");
  }
});

test("a DUPLICATE claim index in the ANSWER drops the whole list (ambiguous anchors)", () => {
  // The model wrote "Claim 1/2" twice with DIFFERENT verdicts — one quote would
  // otherwise be attributable to either block, i.e. to either colour.
  const dupAnswer = [
    "### ✅ Claim 1/2 — Founded in 1998",
    "",
    "Confirmed.",
    "",
    "### ❌ Claim 1/2 — Ships 4M units",
    "",
    "Contradicted.",
  ].join("\n");
  const r = validateClaimQuotes([{ index: 1, quote: "Founded in 1998." }], dupAnswer);
  expect(r.quotes).toEqual([]);
  expect(r.note).toContain("repeats a claim index");
});

test("an entry whose index names no claim is dropped ALONE, keeping the others", () => {
  const r = validateClaimQuotes(
    [
      { index: 2, quote: "Ships 4M units a year." },
      { index: 9, quote: "a heading the model mangled" },
      { index: 0, quote: "1-based, so 0 names nothing" },
    ],
    ANSWER,
  );
  expect(r.quotes).toEqual([{ index: 2, quote: "Ships 4M units a year." }]);
  expect(r.note).toContain("2 claim quotes dropped");
  expect(r.note).toContain("matches no claim");
});

test("the count rule compares against DISTINCT claim indexes", () => {
  // 3 distinct claim indexes ⇒ 4 quotes can never align, whatever they name.
  const r = validateClaimQuotes(
    [
      { index: 1, quote: "a" },
      { index: 2, quote: "b" },
      { index: 3, quote: "c" },
      { index: 4, quote: "d" },
    ],
    ANSWER,
  );
  expect(r.quotes).toEqual([]);
  expect(r.note).toContain("more quotes than claims");
});

test("an answer with no claim headings admits no quotes at all", () => {
  const r = validateClaimQuotes([{ index: 1, quote: "x" }], "just prose, no headings");
  expect(r.quotes).toEqual([]);
  expect(r.note).toContain("more quotes than claims");
});

test("a blank or over-cap quote is dropped ALONE, keeping the rest aligned", () => {
  const r = validateClaimQuotes(
    [
      { index: 1, quote: "x".repeat(CLAIM_QUOTE_MAX + 1) },
      { index: 2, quote: "   " },
      { index: 3, quote: "kept" },
    ],
    ANSWER,
  );
  expect(r.quotes).toEqual([{ index: 3, quote: "kept" }]);
  expect(r.note).toContain("2 claim quotes dropped");
});

test("a max-claims answer with max-length quotes sits exactly at the total cap", () => {
  const wide = Array.from(
    { length: FACTCHECK_MAX_CLAIMS },
    (_, i) => "### ❌ Claim " + (i + 1) + "/" + FACTCHECK_MAX_CLAIMS + " — t\n\nbody",
  ).join("\n\n");
  const quotes = Array.from({ length: FACTCHECK_MAX_CLAIMS }, (_, i) => ({
    index: i + 1,
    quote: "x".repeat(CLAIM_QUOTE_MAX),
  }));
  const r = validateClaimQuotes(quotes, wide);
  expect(r.quotes.length).toBe(FACTCHECK_MAX_CLAIMS);
  expect(r.note).toBeUndefined();
});

test("an over-total list is dropped whole", () => {
  // A 12-claim answer is already past the extractor's own cap (a crafted payload) —
  // 12 × 400 overshoots the derived total bound.
  const wide = Array.from(
    { length: 12 },
    (_, i) => "### \u274c Claim " + (i + 1) + "/12 \u2014 t\n\nbody",
  ).join("\n\n");
  const quotes = Array.from({ length: 12 }, (_, i) => ({
    index: i + 1,
    quote: "x".repeat(CLAIM_QUOTE_MAX),
  }));
  const r = validateClaimQuotes(quotes, wide);
  expect(r.quotes).toEqual([]);
  expect(r.note).toContain("total size");
});

// ── claimQuotesFromClaimsEvent (the client-side lift) ────────────────────────

test("claimQuotesFromClaimsEvent lifts present quotes and skips absent ones", () => {
  expect(
    claimQuotesFromClaimsEvent([
      { index: 1, title: "a", quote: "Founded in 1998." },
      { index: 2, title: "b" }, // implicit claim — extractor gave no quote
      { index: 3, title: "c", quote: "Ships 4M units a year." },
    ]),
  ).toEqual([
    { index: 1, quote: "Founded in 1998." },
    { index: 3, quote: "Ships 4M units a year." },
  ]);
});

test("claimQuotesFromClaimsEvent tolerates junk without throwing", () => {
  expect(claimQuotesFromClaimsEvent(undefined)).toEqual([]);
  expect(claimQuotesFromClaimsEvent(null)).toEqual([]);
  expect(claimQuotesFromClaimsEvent("nope")).toEqual([]);
  expect(claimQuotesFromClaimsEvent([])).toEqual([]);
  expect(claimQuotesFromClaimsEvent([null, "x", { title: "no index", quote: "q" }])).toEqual([]);
});

// ── Inline `<Fact>` annotation helpers ───────────────────────────────────────

test("carriesFactWrapper is the fail-closed PAYLOAD-shape test", () => {
  // Fires for a wrapper-only mark AND for a Fact-wrapped correction — both emit a
  // chip that needs its `#fc-claim-N` target, so both make the appendix mandatory.
  expect(carriesFactWrapper([{ new: '<Fact n="1" v="ok">x</Fact>' }])).toBe(true);
  expect(carriesFactWrapper([{ new: '<Fact n="1" v="bad">rewritten</Fact>' }])).toBe(true);
  expect(carriesFactWrapper([{ new: "plain correction" }])).toBe(false);
  // Only an OPENING tag counts — mid-string prose mentioning the tag does not.
  expect(carriesFactWrapper([{ new: 'talks about <Fact n="1" v="ok">' }])).toBe(false);
  expect(carriesFactWrapper([{ new: 42 }])).toBe(false);
  // The FULL wrapper shape is required: prose that merely BEGINS with the literal
  // tag is an ordinary edit, and classing it as annotated would force the apply
  // route's mandatory-appendix path (answer-or-400) onto it.
  expect(
    carriesFactWrapper([{ new: '<Fact n="4" v="bad">…</Fact> is how a mark is spelled.' }]),
  ).toBe(false);
  expect(carriesFactWrapper([{ new: '<Fact n="4" v="bad">marked</Fact>\n' }])).toBe(true);
  expect(carriesFactWrapper([{ new: '<Fact n="4" v="bad">\nblock form\n</Fact>' }])).toBe(true);
});

test("hasIntegrableClaims: the all-✅ relaxation is .mdx-ONLY", () => {
  // A `.md` page's only output is corrected prose, so it still needs ❌/⚠️…
  expect(hasIntegrableClaims(fcTurn({ answer: ALL_CLEAN }))).toBe(false);
  expect(integrateBarState(fcTurn({ answer: ALL_CLEAN }))).toBe("hidden");
  // …while an annotatable page's marks + appendix are real output — as long as the
  // check kept a verbatim passage for each mark to resolve against.
  const quotes = [{ index: 1, quote: "Founded in 1998" }];
  expect(hasIntegrableClaims(fcTurn({ answer: ALL_CLEAN, annotatable: true, claimQuotes: quotes }))).toBe(
    true,
  );
  expect(
    integrateBarState(fcTurn({ answer: ALL_CLEAN, annotatable: true, claimQuotes: quotes })),
  ).toBe("ready");
  // But an annotatable page with NO parsed claim at all is still nothing to write.
  expect(hasIntegrableClaims(fcTurn({ answer: "just prose", annotatable: true }))).toBe(false);
  expect(integrateBarState(fcTurn({ answer: "just prose", annotatable: true }))).toBe("hidden");
});

test("editChangedChars: a wrapper-only mark costs 0, a Fact-wrapped rewrite does not", () => {
  const span = "A confirmed sentence of some length.";
  const mark: ProposedEdit = {
    claimIndex: 2,
    verdict: "✅",
    old: span,
    new: factWrapperForms(2, "ok", span)[0],
    reason: "",
    resolvedText: span,
  };
  expect(editChangedChars(mark)).toBe(0);
  expect(selectedChangedChars([mark], [true])).toBe(0);
  // The block form too.
  expect(editChangedChars({ ...mark, new: factWrapperForms(2, "ok", span)[1] })).toBe(0);
  // A CORRECTION carrying a wrapper is not free — its prose really changed.
  const fix: ProposedEdit = {
    claimIndex: 1,
    verdict: "❌",
    old: span,
    new: factWrapperForms(1, "bad", "A corrected sentence.")[0],
    reason: "",
    resolvedText: span,
  };
  expect(editChangedChars(fix)).toBeGreaterThan(0);
});

test("annotationIndexes splits the wrapper-only marks out of the proposal", () => {
  const span = "Confirmed span.";
  const edits: ProposedEdit[] = [
    { claimIndex: 1, verdict: "❌", old: "a", new: "b", reason: "", resolvedText: "a" },
    { claimIndex: 2, verdict: "✅", old: span, new: factWrapperForms(2, "ok", span)[0], reason: "", resolvedText: span },
  ];
  expect(annotationIndexes(edits)).toEqual([1]);
});

test("buildIntegrateApplyBody posts the answer UNCONDITIONALLY on an annotated apply", () => {
  const span = "Confirmed span.";
  const marks: ProposedEdit[] = [
    { claimIndex: 2, verdict: "✅", old: span, new: factWrapperForms(2, "ok", span)[0], reason: "", resolvedText: span },
  ];
  // appendCallout FALSE (the clean-page default) must still carry the answer —
  // otherwise the chips ship with no `#fc-claim-N` to point at.
  const body = buildIntegrateApplyBody({
    page: "p",
    baseHash: "h",
    edits: marks,
    selected: [true],
    appendCallout: false,
    answer: "### ✅ Claim 2/2 — x\n",
  });
  expect(body?.appendCallout).toBe(true);
  expect(body?.answer).toContain("Claim 2/2");
  // A plain correction with the checkbox off still posts no answer.
  const plain = buildIntegrateApplyBody({
    page: "p",
    baseHash: "h",
    edits: [{ claimIndex: 1, verdict: "❌", old: "a", new: "b", reason: "" }],
    selected: [true],
    appendCallout: false,
    answer: "### ❌ Claim 1/1 — x\n",
  });
  expect(plain?.appendCallout).toBeUndefined();
  expect(plain?.answer).toBeUndefined();
  // A DESELECTED mark takes the requirement with it.
  const deselected = buildIntegrateApplyBody({
    page: "p",
    baseHash: "h",
    edits: [{ claimIndex: 1, verdict: "❌", old: "a", new: "b", reason: "" }, ...marks],
    selected: [true, false],
    appendCallout: false,
    answer: "### ❌ Claim 1/1 — x\n",
  });
  expect(deselected?.appendCallout).toBeUndefined();
});
