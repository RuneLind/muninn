import { describe, expect, test } from "bun:test";
import {
  answerStamp,
  exportHeading,
  exportStamp,
  formatAnswerExport,
  formatOrphanExport,
  quoteBody,
  restampAnswerExport,
  type ExportAnswer,
} from "./answer-export.ts";

// 2026-10-07 19:32 UTC = 21:32 in Oslo (CEST); 2026-01-15 08:05 UTC = 09:05 (CET).
const SUMMER = Date.UTC(2026, 9, 7, 19, 32);
const WINTER = Date.UTC(2026, 0, 15, 8, 5);

const a = (over: Partial<ExportAnswer> = {}): ExportAnswer => ({
  questionId: "O3",
  authorName: "Synne Testdal",
  asked: true,
  createdAt: SUMMER,
  choice: "B",
  body: "The page's language.",
  version: 2,
  redacted: false,
  ...over,
});

describe("the block", () => {

  test("a `-->` in the path cannot close the header comment", () => {
    const block = formatAnswerExport({ wiki: "w", relPath: "a-->b.md", exportedAt: SUMMER, orphanCount: 0, answers: [a()] });
    expect(block.split("\n")[0]).toBe("<!-- answers · w · a-- >b.md · exported 2026-10-07 21:32 -->");
  });
});

describe("answer export fix round 2: the orphan block", () => {

  test("no orphans ⇒ empty string; a `-->` in the wiki name cannot close the header", () => {
    expect(formatOrphanExport({ wiki: "w", exportedAt: SUMMER, answers: [] })).toBe("");
    const block = formatOrphanExport({ wiki: "a-->b", exportedAt: SUMMER, answers: [{ ...a(), relPath: "p.md", reason: "page_gone" }] });
    expect(block.split("\n")[0]).toBe("<!-- orphaned answers · a-- >b · exported 2026-10-07 21:32 -->");
  });
});
