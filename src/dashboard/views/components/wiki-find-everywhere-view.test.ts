/**
 * The palette's Everywhere section as markup: which fused rows it shows, how
 * a row is numbered after the local rows, what its reason chips say, and that
 * every server-supplied string is escaped. The DOM half (debounce, abort,
 * focus) is pinned by `e2e/wiki-find-everywhere.spec.ts`.
 */

import { describe, expect, test } from "bun:test";
import { findFreeTokens, freeText, hasFindFilters, parseFindQuery } from "./wiki-find.ts";
import {
  FIND_EVERY_FILTERED_NOTE,
  everywhereHref,
  everywherePlan,
  everywhereRows,
  everywhereView,
  findDegradeNote,
  findEverywhereHtml,
  findReasonChipsHtml,
  localReasons,
  markedSnippetHtml,
} from "./wiki-find-view.ts";
import type { FindEverywhereResponse, FindEverywhereResult } from "../../../wiki/find-everywhere.ts";

const SID = "abcdef12-3456-4789-8abc-def012345678";

function row(over: Partial<FindEverywhereResult> = {}): FindEverywhereResult {
  return { wiki: "mimir", relPath: "plans/a.mdx", title: "A", type: "plan", score: 0.03, head: false, legs: {}, ...over };
}

function response(results: FindEverywhereResult[], over: Partial<FindEverywhereResponse["sources"]> = {}): FindEverywhereResponse {
  return {
    q: "q",
    results,
    sources: {
      query: { truncated: false },
      indexes: { ms: 1, skipped: [], stale: [] },
      text: { status: "ok", ms: 1 },
      huginn: { status: "ok", ms: 1 },
      sessions: { status: "ok", ms: 1 },
      ...over,
    },
  };
}

describe("findReasonChipsHtml", () => {
  test("one chip per leg, the session chip carrying its short id, rank and title", () => {
    const html = findReasonChipsHtml(
      row({
        head: true,
        legs: {
          text: { rank: 3 },
          huginn: { rank: 1, snippet: 'a "quoted" <b>' },
          sessions: [{ id: SID, rank: 2, title: "Find <the> page", snippet: { text: "", marks: [] } }],
        },
      }),
    );
    expect(html).toContain(">leg #1<");
    expect(html).toContain(">text #3<");
    expect(html).toContain(">huginn #1<");
    expect(html).toContain(">session abcdef12 #2<");
    expect(html).toContain('title="Session: Find &lt;the&gt; page"');
    expect(html).toContain("&quot;quoted&quot; &lt;b&gt;");
    expect(html).not.toContain("<b>");
  });
});

describe("markedSnippetHtml", () => {
  test("escapes the text and wraps only the marked spans", () => {
    expect(markedSnippetHtml({ text: "<x> felles & wiki", marks: [[4, 10], [13, 17]] })).toBe(
      "&lt;x&gt; <mark>felles</mark> &amp; <mark>wiki</mark>",
    );
  });
});
