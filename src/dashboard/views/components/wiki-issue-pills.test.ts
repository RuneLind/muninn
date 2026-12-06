import { describe, expect, test } from "bun:test";
import { railIssuePillsHtml } from "./wiki-issue-pills.ts";
import type { ListingIssueRef } from "./wiki-filter.ts";
import type { IssueRelation } from "../../../wiki/trackers/types.ts";

const ref = (key: string, ...relations: IssueRelation[]): ListingIssueRef => ({ tracker: "jira", key, relations });
const JIRA = (id: string) => (id === "jira" ? "Jira" : "");

describe("railIssuePillsHtml", () => {

  test("keys are escaped", () => {
    const html = railIssuePillsHtml([ref('A-1"<b>', "stamped")]);
    expect(html).not.toContain("<b>");
    expect(html).toContain('data-issue-keys="A-1&quot;&lt;b&gt;"');
  });
});
