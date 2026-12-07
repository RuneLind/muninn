import { test, expect, describe } from "bun:test";
import {
  buildClaimExtractionPrompt,
  parseClaimList,
  buildClaimVerifyPrompt,
  buildComposePrompt,
  stripFactcheckBlock,
  hasFactcheckBlock,
  FACTCHECK_SENTINEL_START,
  FACTCHECK_SENTINEL_END,
  FACTCHECK_MAX_CLAIMS,
  type Claim,
} from "./factcheck-context.ts";

describe("stripFactcheckBlock", () => {
  test("removes a sentinel-wrapped block, keeping surrounding body", () => {
    const body = `Real content here.\n\n${FACTCHECK_SENTINEL_START}\n## Fact check\n✅ **Claim** supported.\n${FACTCHECK_SENTINEL_END}\n\nMore content.`;
    const out = stripFactcheckBlock(body);
    expect(out).toContain("Real content here.");
    expect(out).toContain("More content.");
    expect(out).not.toContain("Fact check");
    expect(out).not.toContain(FACTCHECK_SENTINEL_START);
    expect(out).not.toContain(FACTCHECK_SENTINEL_END);
  });
});

describe("hasFactcheckBlock", () => {
  test("true only for a COMPLETE paired block", () => {
    expect(
      hasFactcheckBlock(`page\n${FACTCHECK_SENTINEL_START}\n> [!factcheck] x\n${FACTCHECK_SENTINEL_END}\n`),
    ).toBe(true);
    expect(hasFactcheckBlock("a plain page")).toBe(false);
  });

  test("an ORPHAN start sentinel is NOT a block", () => {
    // The bug a bare `includes(START)` produced: the checkbox defaulted ON, the
    // apply APPENDED a second block (the splice found no pair to replace), and the
    // next strip swallowed the prose between the two sentinels.
    const orphan = `intro\n${FACTCHECK_SENTINEL_START}\n> half-written verdict\n\nmore prose`;
    expect(orphan.includes(FACTCHECK_SENTINEL_START)).toBe(true);
    expect(hasFactcheckBlock(orphan)).toBe(false);
  });
});

describe("parseClaimList", () => {
  test("parses a well-formed {claims:[…]} object", () => {
    const raw = '{"claims":[{"title":"Eiffel Tower completed 1889","quote":"completed in 1889"},{"title":"In Paris"}]}';
    const out = parseClaimList(raw);
    expect(out).toEqual([
      { title: "Eiffel Tower completed 1889", quote: "completed in 1889" },
      { title: "In Paris" },
    ]);
  });

  test("drops claims with a missing/blank title", () => {
    const raw = '{"claims":[{"title":""},{"title":"Good"},{"quote":"no title"},{"title":"   "}]}';
    expect(parseClaimList(raw)).toEqual([{ title: "Good" }]);
  });

  test("returns null for an empty claim list (⇒ clean app_error)", () => {
    expect(parseClaimList('{"claims":[]}')).toBeNull();
    expect(parseClaimList('{"claims":[{"title":""}]}')).toBeNull();
  });
});
