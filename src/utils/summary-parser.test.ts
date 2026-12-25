import { test, expect } from "bun:test";
import { BLANK_SUMMARY_ERROR, parseCaptureSummary, parseSummaryResponse } from "./summary-parser.ts";

test("parses CATEGORY and SUMMARY correctly", () => {
  const text = `CATEGORY: ai/claude-code

SUMMARY:
### Key Insights
- Point one
- Point two`;

  const result = parseSummaryResponse(text);
  expect(result.category).toBe("ai/claude-code");
  expect(result.summary).toContain("### Key Insights");
  expect(result.summary).toContain("Point one");
});

test("defaults to ai/general for missing category", () => {
  const text = `Just a plain summary without markers`;
  const result = parseSummaryResponse(text);
  expect(result.category).toBe("ai/general");
  expect(result.summary).toBe("Just a plain summary without markers");
});

test("defaults to ai/general for invalid category", () => {
  const text = `CATEGORY: invalid/category

SUMMARY:
Some summary`;

  const result = parseSummaryResponse(text);
  expect(result.category).toBe("ai/general");
  expect(result.summary).toBe("Some summary");
});

test("handles category with extra whitespace", () => {
  const text = `CATEGORY:   health

SUMMARY:
Health content here`;

  const result = parseSummaryResponse(text);
  expect(result.category).toBe("health");
  expect(result.summary).toBe("Health content here");
});

test("handles case-insensitive CATEGORY and SUMMARY markers", () => {
  const text = `category: tech

summary:
Tech summary`;

  const result = parseSummaryResponse(text);
  expect(result.category).toBe("tech");
  expect(result.summary).toBe("Tech summary");
});

test("scans first 5 lines for category (skips preamble)", () => {
  const text = `Here's the analysis:

CATEGORY: coding

SUMMARY:
Code content`;

  const result = parseSummaryResponse(text);
  expect(result.category).toBe("coding");
  expect(result.summary).toBe("Code content");
});

test("handles empty input", () => {
  const result = parseSummaryResponse("");
  expect(result.category).toBe("ai/general");
  expect(result.summary).toBe("");
});

test("parseCaptureSummary refuses a blank summary and nothing else", () => {
  for (const blank of ["", " \n\t ", "CATEGORY: ai/rag", "CATEGORY:", "CATEGORY: ai/rag\n\nSUMMARY:\n \n"]) {
    expect(() => parseCaptureSummary(blank)).toThrow(BLANK_SUMMARY_ERROR);
  }
  for (const blank of ["\u200b", "CATEGORY: ai/rag\n\nSUMMARY:\n\u2060\n\u200b", "```\n```", "CATEGORY: ai/rag\n\nSUMMARY:\n~~~ markdown\n\u200b\n~~~", "```objective-c\n```", "CATEGORY: ai/rag\n\nSUMMARY:\n``` {.md}\n```"]) {
    expect(() => parseCaptureSummary(blank)).toThrow(BLANK_SUMMARY_ERROR);
  }
  // Short, apologetic or shapeless text is still a summary.
  for (const text of ["N/A", "I cannot summarize this.", "CATEGORY: ai/rag\n\nSUMMARY:\nx", "```\nx\n```", "```Nothing```", "CATEGORY: ai/rag\n\nSUMMARY:\n~~~hello~~~", "a\u200bb", "#", "---", "&nbsp;"]) {
    expect(parseCaptureSummary(text)).toEqual(parseSummaryResponse(text));
  }
});
