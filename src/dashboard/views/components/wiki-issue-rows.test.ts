import { describe, expect, test } from "bun:test";
import {
  draftPlanOffered,
  issueSectionHtml,
  ledgerLabel,
  linkAllKeys,
  linkOffered,
  linkRefusalHtml,
  type IssueSectionOptions,
} from "./wiki-issue-rows.ts";
import { jiraAdapter } from "../../../wiki/trackers/jira.ts";
import type { IssueRow } from "../../../wiki/trackers/types.ts";

const row = (key: string, relations: IssueRow["relations"], over: Partial<IssueRow> = {}): IssueRow => ({
  tracker: "jira",
  key,
  url: `https://example.invalid/browse/${key}`,
  field: "jira",
  relations,
  pageCount: 1,
  planPages: [],
  ...over,
});

const opts = (over: Partial<IssueSectionOptions> = {}): IssueSectionOptions => ({
  labelOf: () => "Jira",
  stampable: true,
  markdown: true,
  relPath: "notes/a.md",
  hrefFor: (r) => `/wiki?relPath=${encodeURIComponent(r)}`,
  ...over,
});

describe("Link", () => {

  test("each named refusal has its sentence; anything else names the reason", () => {
    expect(linkRefusalHtml("not-inline-list", "jira")).toContain("is not an inline");
    expect(linkRefusalHtml("duplicate-key", "jira")).toContain("two <code>jira:</code> lines");
    expect(linkRefusalHtml("skip-list", "jira")).toContain("skip list");
    expect(linkRefusalHtml("not-markdown", "jira")).toContain("markdown");
    expect(linkRefusalHtml("lock-timeout", "jira")).toBe("not linked: lock-timeout");
    expect(linkRefusalHtml("<b>", "jira")).toBe("not linked: &lt;b&gt;");
  });
});

describe("the plan link (modified-click follow-up)", () => {
  test("carries the plan's reader href, never #, so a ⌘-click opens a page", () => {
    const html = issueSectionHtml([row("ABC-1", ["created"], { planPages: [{ relPath: "plans/p.mdx", title: "P" }] })], opts());
    expect(html).toContain('<a class="wiki-issue-plan" href="/wiki?relPath=plans%2Fp.mdx" data-relpath="plans/p.mdx">');
  });
});
