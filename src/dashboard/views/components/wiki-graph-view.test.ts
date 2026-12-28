/**
 * Graph mode's pure half: the `g` rule, the display URL helpers, the lanes
 * markup, the side card and the hover neighbourhood. Synthetic keys.
 */

import { describe, expect, test } from "bun:test";
import {
  GRAPH_FOCUS_ATTR,
  GRAPH_OPEN_ATTR,
  graphCardHtml,
  graphHtml,
  graphKeyToggles,
  graphLedgerText,
  graphAdjacency,
  graphLit,
  graphTruncatedText,
} from "./wiki-graph-view.ts";
import {
  articleUrl,
  readDisplayParams,
  searchWithDisplay,
  urlWithDisplay,
  urlWithJira,
} from "./wiki-filter.ts";
import type { GraphNode, GraphPayload } from "../../../wiki/graph-types.ts";

const issue: GraphNode = {
  id: "issue:jira:DEMO-101",
  lane: "issue",
  hop: 1,
  tracker: "jira",
  key: "DEMO-101",
  label: "Jira",
  url: "https://example.invalid/browse/DEMO-101",
  pageCount: 2,
  planPages: [],
};
const root: GraphNode = { id: "page:a.md", lane: "page", hop: 0, relPath: "a.md", title: "A <b>", type: "note", pageTimeMs: 1, plan: false };
const other: GraphNode = { id: "page:b.md", lane: "page", hop: 2, relPath: "b.md", title: "B", type: "note", pageTimeMs: 1, plan: true };
const session: GraphNode = {
  id: "session:s1",
  lane: "session",
  hop: 1,
  ref: "claude-code:s1",
  provider: "claude-code",
  sessionId: "s1",
  title: null,
  cost: 2,
  first: null,
  last: null,
  missing: false,
  unresolved: true,
};
const pr: GraphNode = { id: "pr:example-org/demo#7", lane: "pr", hop: 2, ref: "example-org/demo#7", url: "https://github.com/example-org/demo/pull/7" };

const payload: GraphPayload = {
  scope: "page",
  root: "a.md",
  depth: 2,
  level: 3,
  lanes: ["issue", "page", "session", "pr"],
  nodes: [issue, root, other, session, pr],
  edges: [
    { source: "issue:jira:DEMO-101", target: "page:a.md", kind: "issue-page", relations: ["created"] },
    { source: "issue:jira:DEMO-101", target: "page:b.md", kind: "issue-page", relations: ["title"] },
    { source: "page:a.md", target: "session:s1", kind: "page-session" },
    { source: "session:s1", target: "pr:example-org/demo#7", kind: "session-pr" },
  ],
  ledger: { configured: true, asked: true, reachable: true, timedOut: false, mergesPartial: false, mergesTruncated: false },
};

describe("graphHtml", () => {
  test("one lane per payload lane, each counting its nodes, the root marked and labels escaped", () => {
    const html = graphHtml(payload, { level: 3, depth: 2, rootLabel: "A <b>" });
    for (const [lane, n] of [["issue", 1], ["page", 2], ["session", 1], ["pr", 1]] as const) {
      expect(html).toContain(`data-lane-count="${lane}">${n}<`);
    }
    expect(html).toContain('class="wiki-graph-node lane-page root"');
    expect(html).toContain('class="wiki-graph-node lane-session bare"');
    expect(html).not.toContain("A <b>");
    expect(html).toContain("A &lt;b&gt;");
    expect(html).not.toContain("data-graph-truncated");
  });
});

test("an issue with a plan and a plan's own page name a plan with the same word", () => {
  const page = globalThis as { __WIKI_LANGUAGE__?: string; __WIKI_TYPE_LABELS__?: Record<string, string> };
  const planned = { ...payload, nodes: [{ ...issue, planPages: [{ relPath: "b.md", title: "B" }] }, other] } as GraphPayload;
  const hints = () => [...graphHtml(planned, { level: 3, depth: 2, rootLabel: "A" }).matchAll(/wiki-graph-node-hint">([^<]*)</g)].map((m) => m[1]);
  try {
    expect(hints()).toEqual(["2 pages · plan", "plan"]);
    page.__WIKI_TYPE_LABELS__ = { plan: "Zqplaner" };
    expect(hints()).toEqual(["2 pages · plan", "plan"]);
    page.__WIKI_LANGUAGE__ = "no";
    expect(hints()).toEqual(["2 sider · Zqplaner", "Zqplaner"]);
    delete page.__WIKI_TYPE_LABELS__;
    expect(hints()).toEqual(["2 sider · plan", "plan"]);
  } finally {
    delete page.__WIKI_LANGUAGE__;
    delete page.__WIKI_TYPE_LABELS__;
  }
});
