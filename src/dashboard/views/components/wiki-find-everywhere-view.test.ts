/**
 * The palette's Everywhere section as markup: which fused rows it shows, how
 * a row is numbered after the local rows, what its reason chips say, and that
 * every server-supplied string is escaped. The DOM half (debounce, abort,
 * focus) is pinned by `e2e/wiki-find-everywhere.spec.ts`.
 */

import { describe, expect, test } from "bun:test";
import { findFreeTokens, freeText, hasFindFilters, parseFindQuery, rankFind } from "./wiki-find.ts";
import {
  FIND_EVERY_FILTERED_NOTE,
  everywhereHref,
  everywherePlan,
  everywhereRows,
  everywhereView,
  findDegradeNote,
  findEverywhereHtml,
  findListHtml,
  findReasonChipsHtml,
  localReasons,
  markedSnippetHtml,
} from "./wiki-find-view.ts";
import type { WikiListing } from "./wiki-filter.ts";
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

test("a page of another wiki has the built-in English word for its type on every wiki; this wiki's own rows have the wiki's word", () => {
  const page = globalThis as { __WIKI_LANGUAGE__?: string; __WIKI_TYPE_LABELS__?: Record<string, string> };
  const own = { relPath: "a.md", title: "A", name: "a", type: "concept", tags: [], aliases: [] } as unknown as WikiListing;
  const types = (html: string) => [...html.matchAll(/wiki-find-type">([^<]*)</g)].map((m) => m[1]);
  const every = () => types(findEverywhereHtml({ kind: "done", data: response([]) }, [row({ type: "concept" }), row({ type: "report" }), row({ type: "zq" })], 0, 0));
  const local = () => types(findListHtml(rankFind([own], "a", { now: 0 }), "a", 0, (p) => p.relPath, () => undefined));
  try {
    page.__WIKI_LANGUAGE__ = "no";
    expect([every(), local()]).toEqual([["concept", "report", "zq"], ["begrep"]]);
    page.__WIKI_TYPE_LABELS__ = { concept: "Zqideer" };
    expect([every(), local()]).toEqual([["concept", "report", "zq"], ["Zqideer"]]);
    page.__WIKI_LANGUAGE__ = "en";
    expect([every(), local()]).toEqual([["concept", "report", "zq"], ["concept"]]);
  } finally {
    delete page.__WIKI_LANGUAGE__;
    delete page.__WIKI_TYPE_LABELS__;
  }
});
