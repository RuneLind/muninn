import { describe, expect, test } from "bun:test";
import { parseRecommendation } from "./question.ts";

describe("parseRecommendation", () => {
  const choices = ["A", "B", "Not now"];
  test.each([
    ["**Recommendation: A.** Because.", "A"],
    ["**Recommendation:** B, since it is cheap.", "B"],
    ["**Recommendation**: A", "A"],
    ["**Anbefaling: B** fordi.", "B"],
    ["**Anbefaling:** A — billigst.", "A"],
    ["**Anbefaling**: B", "B"],
    ["Text first.\n\n**Recommendation:** `A` as written.", "A"],
    ["**Recommendation:** **B**", "B"],
    ["**Recommendation: Not now**, wake on load.", "Not now"],
    ["```\n**Recommendation: A**\n```\n\n**Recommendation:** B", "B"],
    ["```md\n**Anbefaling:** A\n```\n\n**Anbefaling:** B fordi.", "B"],
  ])("%s", (body, want) => {
    expect(parseRecommendation(body, choices)).toBe(want);
  });

  test("an unclosed fence stays prose, as the reader shows it", () => {
    expect(parseRecommendation("```\n**Recommendation: A**", ["A", "B"])).toBe("A");
  });

  test("no choices, no recommendation; the longest choice wins", () => {
    expect(parseRecommendation("**Recommendation: A**", [])).toBeNull();
    expect(parseRecommendation("**Recommendation: Not now**", ["Not", "Not now"])).toBe("Not now");
  });
});
