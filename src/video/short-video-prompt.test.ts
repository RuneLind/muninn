/**
 * The merged short-video prompt — the two builders it replaced, and the
 * positions that are load-bearing.
 *
 * Two things this file exists to pin, and neither is visible from
 * `prompt-pieces.test.ts` (which only checks that a builder is the join of its
 * own pieces — both sides of that comparison move together):
 *
 *  - **The composed string, as a literal.** A second spelling of the prompt is
 *    normally the thing to avoid; here it is the change-detector, exactly as
 *    `summarizer-shared.test.ts`'s scaffold literal is. It is what proves the
 *    shared envelope's `before`/`after` slots reproduce the hand-rolled
 *    numbering — `1.` read the frames, `2.` visual-only, `3.` CATEGORY, `4.`
 *    SUMMARY, `5.` structure, `6.` no commentary — rather than merely producing
 *    a plausible prompt.
 *  - **The no-commentary rule's POSITION.** Without it the model narrates its
 *    frame Reads and the chatter streams into the shelf card ahead of the
 *    summary; stated before the structure step it reads as a rule about the
 *    frames rather than about the whole answer. Its presence AND its place after
 *    the structure are asserted.
 */

import { test, expect, describe } from "bun:test";
import { VALID_CATEGORIES } from "../utils/summary-parser.ts";
import { SUMMARY_STRUCTURE_BULLETS } from "../summaries/summary-structure.ts";
import { SHIPPED_CAPTURE_PRESETS, type CapturePreset } from "../summaries/presets.ts";
import { joinPromptPieces } from "../summaries/prompt-pieces.ts";
import {
  TIKTOK_PROMPT_SPEC,
  X_VIDEO_PROMPT_SPEC,
  buildShortVideoSystemPrompt,
  buildShortVideoUserPrompt,
  formatTimestamp,
  frameListBlock,
  shortVideoSystemPromptPieces,
} from "./short-video-prompt.ts";

const STANDARD = SHIPPED_CAPTURE_PRESETS.find((p) => p.id === "standard")!;

/** A one-bullet kind, so the whole-prompt literal below fits on a page. */
const TINY: CapturePreset = {
  id: "tiny",
  label: "Tiny",
  instruction: "- One bullet, and nothing else.",
  run: { thinking: "capped", model: "bot" },
};

describe("the composed system prompt", () => {

  test("the builder is the join of its own pieces, with the ids the page tints by", () => {
    const input = { preset: STANDARD, title: "T", url: "U", author: "A" };
    const pieces = shortVideoSystemPromptPieces(TIKTOK_PROMPT_SPEC, input);
    expect(joinPromptPieces(pieces)).toBe(buildShortVideoSystemPrompt(TIKTOK_PROMPT_SPEC, input));
    expect(pieces.map((p) => p.id)).toEqual([
      "intro",
      "instructions",
      "read-frames",
      "visual-only",
      "envelope",
      "structure",
      "no-commentary",
      "context",
    ]);
    // No empty span: an absent piece must be dropped, not tinted as nothing.
    for (const p of pieces) expect(p.text.length).toBeGreaterThan(0);
  });

  test("`frames: false` drops the frame spans, so the page has nothing frame-shaped to tint", () => {
    const input = { preset: STANDARD, title: "T", url: "U", author: "A", frames: false } as const;
    const pieces = shortVideoSystemPromptPieces(X_VIDEO_PROMPT_SPEC, input);
    expect(pieces.map((p) => p.id)).toEqual([
      "intro",
      "envelope",
      "structure",
      "no-commentary",
      "context",
    ]);
    const prompt = joinPromptPieces(pieces);
    expect(prompt).toBe(buildShortVideoSystemPrompt(X_VIDEO_PROMPT_SPEC, input));
    expect(prompt).not.toContain("Read ALL the frame images");
    expect(prompt).not.toContain("visual-only");
    expect(prompt).not.toContain(X_VIDEO_PROMPT_SPEC.frameClause);
    // The whole word, anywhere: the no-commentary rule's second sentence is an
    // order about frames, and it survived the two `toContain`s above. A prompt
    // that mentions frames it was not given is the defect this axis exists to
    // remove, wherever the mention lives.
    expect(prompt).not.toMatch(/frames?/i);
  });
});
