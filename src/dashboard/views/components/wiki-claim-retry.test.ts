import { test, expect, describe } from "bun:test";
import {
  appendLedeAmendment,
  claimOutcomeMapFromRows,
  buildClaimRetryUrl,
  claimBlockIndex,
  claimCountFromMap,
  claimRefFromHeadingText,
  claimRetryBatchLabel,
  claimRetryDoneCopy,
  claimRetryRunningCopy,
  claimRetryStoppedCopy,
  claimRetryUrlFor,
  isRetryableOutcome,
  outcomeCountsFromMap,
  renumberClaimBlockHeading,
  retryableClaims,
  spliceClaimBlock,
} from "./wiki-claim-retry.ts";
import { parseFactcheckClaims } from "./wiki-integrate.ts";
import { formatWebHtml } from "../../../web/web-format.ts";

const LEDE = "Overall: two of the three claims hold up.";

const MULTI = [
  LEDE,
  "",
  "### ✅ Claim 1/3 — Ships worldwide",
  "",
  "Confirmed by the filing.",
  "",
  "Confidence: 88/100",
  "",
  "### ❓ Claim 2/3 — Revenue doubled",
  "",
  "Verification timed out after 110s.",
  "",
  "### ❌ Claim 3/3 — Founded in 1990",
  "",
  "The company was founded in 1994.",
].join("\n");

const SINGLE = ["### ❓ Claim 1/1 — Revenue doubled", "", "Verification timed out after 110s."].join("\n");

const RETRIED_BLOCK = [
  "### ✅ Claim 2/3 — Revenue doubled",
  "",
  "The 2025 filing reports revenue up 104%.",
  "",
  "Confidence: 82/100",
].join("\n");

// ── spliceClaimBlock ──────────────────────────────────────────────────

test("spliceClaimBlock replaces exactly the matching block, siblings byte-identical", () => {
  const out = spliceClaimBlock(MULTI, 2, RETRIED_BLOCK)!;
  expect(out).toContain("### ✅ Claim 2/3 — Revenue doubled");
  expect(out).not.toContain("Verification timed out");
  // The two siblings survive byte-for-byte, separators included.
  expect(out).toContain("### ✅ Claim 1/3 — Ships worldwide\n\nConfirmed by the filing.\n\nConfidence: 88/100\n\n");
  expect(out).toContain("\n\n### ❌ Claim 3/3 — Founded in 1990\n\nThe company was founded in 1994.");
  expect(out.startsWith(LEDE)).toBe(true);
  // Still parses as three claims in order.
  expect(parseFactcheckClaims(out).map((c) => c.index)).toEqual([1, 2, 3]);
});

test("spliceClaimBlock replaces the LAST block without eating the tail", () => {
  const out = spliceClaimBlock(MULTI, 3, "### ✅ Claim 3/3 — Founded in 1994\n\nCorrected.")!;
  expect(out).toContain("### ✅ Claim 3/3 — Founded in 1994");
  expect(out).toContain("### ❓ Claim 2/3 — Revenue doubled");
  expect(parseFactcheckClaims(out).map((c) => c.verdict)).toEqual(["✅", "❓", "✅"]);
});

test("spliceClaimBlock returns null for an unknown index or an empty block", () => {
  expect(spliceClaimBlock(MULTI, 9, RETRIED_BLOCK)).toBeNull();
  expect(spliceClaimBlock(MULTI, 2, "   ")).toBeNull();
});

test("spliceClaimBlock stops at a non-claim ### heading", () => {
  const withTail = MULTI + "\n\n### Notes\n\nUnrelated section.";
  const out = spliceClaimBlock(withTail, 3, "### ✅ Claim 3/3 — Founded in 1994\n\nCorrected.")!;
  expect(out).toContain("### Notes\n\nUnrelated section.");
});

test("appendLedeAmendment writes NOTHING on a single-claim answer (there is no lede)", () => {
  // `assembleFactcheckAnswer` returns the lone block and Phase 3 never runs, so an
  // amendment would invent a lede above the ### heading — the sel-mode case.
  const spliced = spliceClaimBlock(SINGLE, 1, "### ✅ Claim 1/1 — Revenue doubled\n\nConfirmed.")!;
  expect(appendLedeAmendment(spliced, 1)).toBe(spliced);
  expect(appendLedeAmendment(spliced, 1).startsWith("### ")).toBe(true);
});

test("claimOutcomeMapFromRows lifts the live checklist onto the persisted map", () => {
  const map = claimOutcomeMapFromRows([
    { index: 1, status: "done", outcome: "verified" },
    { index: 2, status: "done", outcome: "timeout" },
    { index: 3, status: "done" }, // older server: a real verdict block
    { index: 4, status: "pending" }, // never ruled — must NOT default to verified
    { index: 5, status: "done", outcome: "bogus" }, // unknown wire value — skipped
  ]);
  expect(map).toEqual({ 1: "verified", 2: "timeout", 3: "verified" });
  // An empty/absent checklist stores nothing rather than an empty object, so a
  // single-claim turn with no checklist reads as "pre-field" rather than "no claims".
  expect(claimOutcomeMapFromRows([])).toBeUndefined();
  expect(claimOutcomeMapFromRows(undefined)).toBeUndefined();
});

// ── fence awareness + extent parity (the shared line-walk) ────────────

/** A verdict block that QUOTES a claim heading inside a fenced code block —
 *  models do this when restating what they were asked to check. */
const WITH_FENCE = [
  LEDE,
  "",
  "### ✅ Claim 1/3 — Ships worldwide",
  "",
  "I was asked to check:",
  "",
  "```",
  "### ❓ Claim 2/3 — Revenue doubled",
  "```",
  "",
  "Confirmed by the filing.",
  "",
  "### ❓ Claim 2/3 — Revenue doubled",
  "",
  "Verification timed out after 110s.",
  "",
  "### ❌ Claim 3/3 — Founded in 1990",
  "",
  "The company was founded in 1994.",
].join("\n");

test("a claim heading quoted inside a fence is not a claim", () => {
  expect(parseFactcheckClaims(WITH_FENCE).map((c) => c.index)).toEqual([1, 2, 3]);
  // Claim 1's block keeps the whole fence, closing marker included.
  expect(parseFactcheckClaims(WITH_FENCE)[0]!.block).toContain("```\n### ❓ Claim 2/3");
});

test("spliceClaimBlock targets the REAL heading, not the one quoted in a fence", () => {
  const out = spliceClaimBlock(WITH_FENCE, 2, RETRIED_BLOCK)!;
  // The fence survives intact — the old splicer started inside it and ate the
  // closing ```, rendering the rest of the answer as one code block.
  expect(out).toContain("```\n### ❓ Claim 2/3 — Revenue doubled\n```");
  expect((out.match(/```/g) || []).length).toBe(2);
  expect(out).toContain("The 2025 filing reports revenue up 104%.");
  expect(out).not.toContain("Verification timed out");
  expect(out).toContain("Confirmed by the filing.");
  expect(parseFactcheckClaims(out).map((c) => c.index)).toEqual([1, 2, 3]);
});

test("a #### sub-heading is CONTENT, not the end of the block (extent parity)", () => {
  const withSub = [
    LEDE,
    "",
    "### ❓ Claim 1/2 — First",
    "",
    "#### Why this is hard",
    "",
    "STALE TAIL that must not survive a splice.",
    "",
    "### ✅ Claim 2/2 — Second",
    "",
    "ok",
  ].join("\n");
  // The parser has always treated it as content; the splicer used to stop there.
  expect(parseFactcheckClaims(withSub)[0]!.block).toContain("STALE TAIL");
  const out = spliceClaimBlock(withSub, 1, "### ✅ Claim 1/2 — First\n\nFresh verdict.")!;
  expect(out).not.toContain("STALE TAIL");
  expect(out).not.toContain("#### Why this is hard");
  expect(out).toContain("### ✅ Claim 2/2 — Second");
});

test("retryableClaims skips a DUPLICATED index — ambiguous, not retryable", () => {
  const dup = [
    LEDE,
    "",
    "### ❓ Claim 1/2 — First",
    "",
    "timed out",
    "",
    "### ❓ Claim 1/2 — First, again",
    "",
    "timed out too",
    "",
    "### ❓ Claim 2/2 — Second",
    "",
    "timed out",
  ].join("\n");
  expect(parseFactcheckClaims(dup)).toHaveLength(3);
  // Claim 1 appears twice: no single block a retry could replace, and the batch
  // would otherwise launch it twice.
  expect(retryableClaims(dup, { 1: "timeout", 2: "timeout" }).map((c) => c.index)).toEqual([2]);
});

// ── renumbered headings are CORRECTED, not thrown away (defect A4) ────

test("spliceClaimBlock RENUMBERS a block whose heading drifted, and splices it", () => {
  // The route accepts a renumbered heading on purpose (`isClaimVerdictBlock` calls
  // it a formatting wobble rather than a wrong claim, because refusing it discards
  // a completed 180s verification). The client refusing it moved that loss to the
  // last hop. It is rewritten to the claim that was ASKED about, keeping the
  // verdict emoji and the title as returned.
  const out = spliceClaimBlock(MULTI, 3, "### ✅ Claim 1/1 — Founded in 1994\n\nCorrected.")!;
  expect(out).toContain("### ✅ Claim 3/3 — Founded in 1994");
  expect(out).not.toContain("Claim 1/1");
  expect(out).toContain("Corrected.");
  // No duplicate index, siblings untouched, still three claims in order.
  expect(parseFactcheckClaims(out).map((c) => c.index)).toEqual([1, 2, 3]);
  expect(parseFactcheckClaims(out).map((c) => c.verdict)).toEqual(["✅", "❓", "✅"]);
  // `m` comes from the block being REPLACED, so the heading stays in step with the
  // siblings even when the model renumbered both halves.
  expect(spliceClaimBlock(MULTI, 2, "### ⚠️ claim 5 / 9 — Revenue")!).toContain(
    "### ⚠️ claim 2 / 3 — Revenue",
  );
});

test("spliceClaimBlock still refuses a block with NO claim heading at all", () => {
  // Without the `### <emoji> Claim n/m` anchor everything downstream stops seeing
  // the claim — there is nothing to renumber.
  expect(spliceClaimBlock(MULTI, 2, "Just some prose, no heading.")).toBeNull();
  // A heading only visible inside a fence is not an anchor either.
  expect(spliceClaimBlock(MULTI, 2, "```\n### ✅ Claim 2/3 — quoted\n```")).toBeNull();
});

// ── post-splice invariant guard (defect A1) ───────────────────────────

/** A fence that OPENS inside claim 1's block and CLOSES after claim 2's heading.
 *  The heading is masked, so the extent scan runs straight through it and the
 *  splice would replace both claims with one — deleting claim 2 from an answer
 *  ➕/integrate then commit to the wiki page. The pre-adc4063 fence-blind splicer
 *  stopped at the first `###` and kept claim 2. */
const MASKED_SIBLING = [
  LEDE,
  "",
  "### ❓ Claim 1/2 — First",
  "",
  "Here is what a verdict looks like:",
  "",
  "```md",
  "some sample",
  "",
  "### ✅ Claim 2/2 — Second",
  "",
  "ok",
  "```",
  "",
  "Verification timed out after 110s.",
].join("\n");

test("the invariant guard REFUSES a splice that would delete a masked sibling", () => {
  // The parse itself cannot see claim 2 (it is inside a fence), which is exactly
  // why the guard is a line-SHAPE check and not a parse comparison.
  expect(parseFactcheckClaims(MASKED_SIBLING).map((c) => c.index)).toEqual([1]);
  expect(spliceClaimBlock(MASKED_SIBLING, 1, "### ✅ Claim 1/2 — First\n\nFresh verdict.")).toBeNull();
});

test("the guard refuses any region carrying a fence delimiter", () => {
  // A retryable claim's block is a one-line synthetic stub — timed out / skipped /
  // errored — so a fence inside the region means the extent is not trustworthy.
  // Costing a failed retry is the deliberate trade against a corrupted answer.
  const fencedRegion = [
    LEDE,
    "",
    "### ❓ Claim 1/2 — First",
    "",
    "```",
    "quoted",
    "```",
    "",
    "timed out",
    "",
    "### ✅ Claim 2/2 — Second",
    "",
    "ok",
  ].join("\n");
  expect(spliceClaimBlock(fencedRegion, 1, "### ✅ Claim 1/2 — First\n\nFresh.")).toBeNull();
  // The sibling whose block is clean still splices.
  expect(spliceClaimBlock(fencedRegion, 2, "### ⚠️ Claim 2/2 — Second\n\nHedged.")).not.toBeNull();
});

// ── the amendment can never land mid-answer (defect A3) ───────────────

test("appendLedeAmendment lands ABOVE claim 1 when a pseudo-fence sits in the lede", () => {
  // The failure: a stray ``` in the lede masked claim 1's heading, so the "first
  // claim heading" was claim 2's — and the amendment was inserted BETWEEN the two
  // verdict blocks, in an answer ➕/integrate commit to the wiki page.
  const strayFence = [
    LEDE,
    "",
    "```unclosed",
    "",
    "### ❓ Claim 1/2 — First",
    "",
    "timed out",
    "",
    "### ❓ Claim 2/2 — Second",
    "",
    "timed out",
  ].join("\n");
  const out = appendLedeAmendment(strayFence, 2);
  expect(out).toContain("_Claim 2 was re-checked after the initial run._");
  expect(out.indexOf("_Claim 2 was")).toBeLessThan(out.indexOf("### ❓ Claim 1/2"));
});

test("appendLedeAmendment NEVER changes the claim set (the invariant guard)", () => {
  // Belt-and-braces backstop: the amendment is a lede edit by definition, so if the
  // rewrite moved any claim block the answer is returned untouched. A missing
  // amendment is cosmetic; a mid-answer one is durable corruption.
  for (const src of [MULTI, WITH_FENCE, appendLedeAmendment(MULTI, 2)]) {
    const before = parseFactcheckClaims(src);
    const after = parseFactcheckClaims(appendLedeAmendment(src, 3));
    expect(after.map((c) => c.index)).toEqual(before.map((c) => c.index));
    expect(after.map((c) => c.block)).toEqual(before.map((c) => c.block));
  }
});
