import { test, expect, describe } from "bun:test";
import {
  prepareWikiPageBody,
  prepareExplainerBody,
  prepareSummaryDocBody,
  prepareShareBody,
  clipShareBody,
  SHARE_BODY_MAX,
  SHARE_BODY_CLIP_MARKER,
} from "./body-prep.ts";
import { FACTCHECK_SENTINEL_START, FACTCHECK_SENTINEL_END } from "../wiki/factcheck-context.ts";

describe("prepareWikiPageBody", () => {

  test("strips a persisted fact-check block whole (sentinels and inner prose)", () => {
    const raw = [
      "Body before.",
      "",
      FACTCHECK_SENTINEL_START,
      "> [!factcheck] Fact-checked",
      "> Claim 1 was wrong.",
      FACTCHECK_SENTINEL_END,
      "",
      "Body after.",
    ].join("\n");
    const out = prepareWikiPageBody(raw);
    expect(out).toBe("Body before.\n\nBody after.");
    expect(out).not.toContain("factcheck");
  });

  test("unwraps <Fact> marks but keeps the passage prose", () => {
    const raw = 'It weighed <Fact n="4" v="bad">1.32 kg</Fact> at launch.';
    expect(prepareWikiPageBody(raw)).toBe("It weighed 1.32 kg at launch.");
  });

  // Adversarial review, EXECUTED repro: the component strip used to be
  // `similar.ts`'s, built on the newline-CROSSING tag source. A malformed opener
  // plus any later `>` deleted the prose between them.
  test("a malformed component opener does not swallow the prose below it", () => {
    const raw = [
      '<Callout tone="info"',
      "",
      "The paragraph that must survive.",
      "",
      "A quote> with a stray angle bracket.",
    ].join("\n");
    const out = prepareWikiPageBody(raw);
    expect(out).toContain("The paragraph that must survive.");
    expect(out).toContain("stray angle bracket");
  });

  test("flattens wiki-internal links and keeps external ones", () => {
    const raw = "See [[Harness Engineering]], [the plan](plans/x.mdx) and [docs](https://example.com).";
    expect(prepareWikiPageBody(raw)).toBe(
      "See Harness Engineering, the plan and [docs](https://example.com).",
    );
  });

  test("runs the whole pipeline in order on a realistic page", () => {
    const raw = [
      "---",
      "title: Zone 2",
      "type: concept",
      "---",
      "",
      '<Callout tone="warn">',
      "Read [[Cardio Basics|the basics]] first.",
      "</Callout>",
      "",
      'The rate is <Fact n="1" v="ok">**180 bpm**</Fact> per [the study](https://example.com/s).',
      "",
      FACTCHECK_SENTINEL_START,
      "> [!factcheck] appendix",
      FACTCHECK_SENTINEL_END,
    ].join("\n");
    expect(prepareWikiPageBody(raw)).toBe(
      "Read the basics first.\n\nThe rate is **180 bpm** per [the study](https://example.com/s).",
    );
  });
});

describe("prepareSummaryDocBody", () => {

  test("a `tags:` line MID-BODY survives — the strip is head-anchored", () => {
    // The dashboard client pattern (no head anchor, no `g`) deletes the first
    // `tags:`-prefixed line anywhere in the doc. Do not copy that bug.
    const raw = "[coll > path]\nThe author explains their scheme.\n\ntags: are how huginn files things.";
    const out = prepareSummaryDocBody(raw);
    expect(out).toContain("tags: are how huginn files things.");
    expect(out).toBe("The author explains their scheme.\n\ntags: are how huginn files things.");
  });

  // Adversarial review, EXECUTED repros: the pattern only required a bracketed
  // segment at the head, so any document OPENING with a bracket lost it — a
  // markdown link came back as a bare URL in parentheses, a bracketed lead-in
  // lost its first words. The breadcrumb now has to own its whole line.
  test("a leading markdown link is NOT a breadcrumb", () => {
    const raw = "[Read the original](https://example.com/post)\n\nBody";
    expect(prepareSummaryDocBody(raw)).toBe(raw);
  });

  test("a bracketed lead-in on a prose line is NOT a breadcrumb", () => {
    const raw = "[TL;DR] Everything you need";
    expect(prepareSummaryDocBody(raw)).toBe(raw);
  });

  test("a real full-line breadcrumb is still stripped", () => {
    expect(prepareSummaryDocBody("[youtube-summaries > 2026-08-01 > Talk]   \nBody")).toBe("Body");
  });

  // Round-2 review, EXECUTED repros: the line body was `[^\]\n]*`, which cannot
  // cross the inner `]` of a bracketed TITLE — so a real breadcrumb matched
  // nothing and leaked whole into the shared post. Greedy-to-the-last-`]` fixes
  // it, and the ` > ` requirement is what stops the greediness from eating a
  // bracketed prose line.
  test("a breadcrumb whose title contains brackets is still stripped", () => {
    const raw = "[tech > guides > The [2026 Guide]]\n\nThe summary body.";
    expect(prepareSummaryDocBody(raw)).toBe("The summary body.");
  });

  test("a bracketed lead-in ON ITS OWN LINE is NOT a breadcrumb", () => {
    // Owns its line, so the line anchor alone let this through — it is the ` > `
    // requirement that saves it. Huginn builds every capture breadcrumb as
    // `"[" + " > ".join(parts) + "]"` over `<category>/<title>.md`, so a real one
    // always has at least one separator.
    const raw = "[TL;DR]\nEverything you need";
    expect(prepareSummaryDocBody(raw)).toBe(raw);
  });
});

describe("clipShareBody", () => {

  test("an over-cap body is clipped AND marked — the marker rides INSIDE the cap", () => {
    // The cap is hard: marker included, the result never exceeds `max`. Appended
    // on top (as it was until review) every clipped body came back 62 over.
    const out = clipShareBody("y".repeat(SHARE_BODY_MAX + 500));
    expect(out.endsWith(SHARE_BODY_CLIP_MARKER)).toBe(true);
    expect(out.length).toBe(SHARE_BODY_MAX);
  });

  // The budget must be ODD for this test to mean anything. Each 🚀 is two code
  // units, so an EVEN budget lands on a pair boundary and a bare `slice` would
  // pass unnoticed — which is exactly what happened when this case was re-based
  // to max=100 (budget 38). max=101 gives budget 39: an unsafe slice splits the
  // 20th rocket and leaves a U+FFFD, so the assertion fails as intended.
  test("truncation is surrogate-safe — no U+FFFD from a cut astral char (ODD budget)", () => {
    const max = 101;
    const budget = max - SHARE_BODY_CLIP_MARKER.length;
    expect(budget % 2).toBe(1); // the whole point — guard the guard
    const out = clipShareBody("🚀".repeat(200), max);
    expect(out).not.toContain("�");
    expect(out.startsWith("🚀🚀")).toBe(true);
    expect(out.length).toBeLessThanOrEqual(max);
    expect(out.endsWith(SHARE_BODY_CLIP_MARKER)).toBe(true);
    // A bare `slice` would have produced the lone high surrogate this rejects.
    expect("🚀".repeat(200).slice(0, budget)).toContain("\ud83d");
    expect(out.slice(0, -SHARE_BODY_CLIP_MARKER.length)).not.toContain("\ud83d\ud83d");
  });

  // Round-2 review, MEASURED: clamping only the budget still returned a
  // 62-character result for max=10 — the caller's hard bound violated at exactly
  // the sizes where it binds hardest. The cap is unconditional now: below the
  // marker's own length the marker is dropped rather than emitted over budget.
  describe("the cap is hard at every boundary, marker or no marker", () => {
    const body = "z".repeat(500);
    const markerLen = SHARE_BODY_CLIP_MARKER.length;

    test("no max in 0..200 ever produces a result over its own bound", () => {
      for (let max = 0; max <= 200; max++) {
        expect(clipShareBody(body, max).length).toBeLessThanOrEqual(max);
      }
    });
  });
});
