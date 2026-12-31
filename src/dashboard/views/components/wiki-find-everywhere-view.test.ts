/**
 * The palette's Everywhere section as markup: which fused rows it shows, how
 * a row is numbered after the local rows, what its reason chips say, and that
 * every server-supplied string is escaped. The DOM half (debounce, abort,
 * focus) is pinned by `e2e/wiki-find-everywhere.spec.ts`.
 */

import { describe, expect, test } from "bun:test";
import { findFreeTokens, freeText, hasFindFilters, parseFindQuery, drawnResult, rankFind } from "./wiki-find.ts";
import {
  FIND_EVERY_FILTERED_NOTE,
  everywhereHref,
  everywherePlan,
  everywhereRows,
  everywhereView,
  findDegradeNote,
  findEverywhereHtml,
  findListHtml,
  findSideHtml,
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

test("the panel says in words which session led to the page, and no leg's name", () => {
  const found = row({ head: true, legs: { text: { rank: 3 }, sessions: [{ id: SID, rank: 2, title: "Find <the> page", snippet: { text: "", marks: [] } }] } });
  const html = findSideHtml({ page: { title: "A", type: "plan", relPath: "a.md" }, terms: [], found, inSeries: null });
  expect(html).toContain("from the session «Find &lt;the&gt; page»");
  expect(/leg|huginn|abcdef12|#\d/.test(html)).toBe(false);
});

test("an answer gives each tab its own pages", () => {
  const data = response([row({ type: "plan", relPath: "p.md" }), row({ type: "concept", relPath: "c.md" })]);
  const at = (tab: "all" | "pages" | "plans") => everywhereRows(data, new Set(), tab).map((r) => r.relPath);
  expect([at("all"), at("pages"), at("plans")]).toEqual([["p.md", "c.md"], ["c.md"], ["p.md"]]);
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
  const types = (html: string) => [...html.matchAll(/wiki-find-type [a-z]+"( lang="en")?>([^<]*)</g)].map((m) => `${m[2]}${m[1] ? " (en)" : ""}`);
  const every = () => types(findEverywhereHtml({ kind: "done", data: response([]) }, [row({ type: "concept" }), row({ type: "report" }), row({ type: "zq" })], 0, 0));
  const local = () => types(findListHtml(drawnResult(rankFind([own], "a", { now: 0 }), 0, () => ({})), "a", 0, (p) => p.relPath));
  try {
    page.__WIKI_LANGUAGE__ = "no";
    expect([every(), local()]).toEqual([["Concept (en)", "Report (en)", "Zq (en)"], ["Begrep"]]);
    page.__WIKI_TYPE_LABELS__ = { concept: "Zqideer" };
    expect([every(), local()]).toEqual([["Concept (en)", "Report (en)", "Zq (en)"], ["Zqideer"]]);
    page.__WIKI_LANGUAGE__ = "en";
    expect([every(), local()]).toEqual([["Concept (en)", "Report (en)", "Zq (en)"], ["Concept"]]);
  } finally {
    delete page.__WIKI_LANGUAGE__;
    delete page.__WIKI_TYPE_LABELS__;
  }
});
