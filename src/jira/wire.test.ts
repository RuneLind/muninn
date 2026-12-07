/**
 * The two archive-listing helpers that live in the wire module, and the reason
 * they live there rather than beside the page: the DB reader derives a row's
 * title and clamps the caller's limit, the route clamps the query param, and the
 * page renders the result — three callers, one spelling.
 *
 * Plus `effectiveCoverage`, which is the OTHER thing this module owns: the
 * derivation the `done` payload and the archive row both read.
 *
 * Synthetic text only — muninn is a public repo.
 */

import { describe, expect, test } from "bun:test";
import {
  JIRA_ARCHIVE_LIMIT_DEFAULT,
  JIRA_ARCHIVE_LIMIT_MAX,
  JIRA_TITLE_SCAN_CHARS,
  clampJiraArchiveLimit,
  depthLabel,
  jiraArchiveUrl,
  effectiveCoverage,
  jiraDraftTitle,
  jiraDraftUrl,
} from "./wire.ts";

describe("clampJiraArchiveLimit", () => {

  test("bounds are held at both ends", () => {
    expect(clampJiraArchiveLimit("0")).toBe(1);
    expect(clampJiraArchiveLimit("-4")).toBe(1);
    expect(clampJiraArchiveLimit("100000")).toBe(JIRA_ARCHIVE_LIMIT_MAX);
    expect(clampJiraArchiveLimit("7")).toBe(7);
  });

  test("`Number()`, not `parseInt` — the clampIntQuery rule", () => {
    // `parseInt("1e3")` is 1, which answers a request for a thousand rows with
    // one and says nothing about why.
    expect(clampJiraArchiveLimit("1e3")).toBe(JIRA_ARCHIVE_LIMIT_MAX);
    expect(clampJiraArchiveLimit("12.6")).toBe(13);
  });
});

/**
 * `effectiveCoverage` — what retrieval found, narrowed by what this draft kept.
 *
 * The bug it is written against, measured on the composer's first real run:
 * huginn was down, every sub-search threw and was swallowed as `{resultCount: 0}`,
 * and the reader was told *"nothing in jira-issues, melosys-confluence-v3 or
 * nav-wiki covered this search"* about a corpus that was never asked. The
 * `unreachable` verdict says so instead — and it must survive the zero-retained
 * branch, which would otherwise re-create the exact lie.
 *
 * The FOUR-value union stays live even though only the thread path writes today:
 * `retrieval_coverage` is historical data on rows the archive still renders.
 */
describe("effectiveCoverage", () => {
  test("zero retained does NOT convert `unreachable` into a claim about the corpus", () => {
    // An unreachable retrieval has nothing to retain BY CONSTRUCTION.
    expect(effectiveCoverage("unreachable", 0)).toBe("unreachable");
  });

  test("the other verdicts are untouched", () => {
    expect(effectiveCoverage("answer", 0)).toBe("no_hits");
    expect(effectiveCoverage("answer", 3)).toBe("answer");
    expect(effectiveCoverage("low_confidence", 3)).toBe("low_confidence");
    expect(effectiveCoverage(null, 3)).toBe("answer");
  });
});
