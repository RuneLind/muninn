/**
 * A Jira key's status pill, for Connections and the issue board. The words come
 * in with the call: the board is English, and importing the frame's table here
 * would put both languages in its script.
 */
import type { IssueRow } from "../../../wiki/trackers/types.ts";
import { escHtml as esc } from "./escape.ts";

/** The pill's English words, which the frame's table takes too. */
export const ISSUE_STATUS_EN = {
  issueUpdated: (label: string, day: string) => `${label} last updated ${day}, as of huginn's last capture`,
  issueCaptured: "as of huginn's last capture",
  issueUnknown: "not in huginn",
  issueUnknownTitle: (label: string) => `huginn holds no ${label} issue with this key`,
  issueNoStatus: "no status",
};

/** A key's status pill from its lookup facts; empty when the lookup did not
 *  answer. `label` is the tracker's (`Jira`). */
export function statusHtml(row: Pick<IssueRow, "category" | "known" | "status" | "updated">, label: string, w: typeof ISSUE_STATUS_EN): string {
  if (!row.category) return "";
  if (row.known === false) {
    return `<span class="wiki-issue-status cat-unknown" title="${esc(w.issueUnknownTitle(label))}">${w.issueUnknown}</span>`;
  }
  const when = row.updated ? row.updated.slice(0, 10) : "";
  const title = when ? w.issueUpdated(label, when) : w.issueCaptured;
  const text = row.status || w.issueNoStatus;
  return `<span class="wiki-issue-status cat-${esc(row.category)}" data-status-cat="${esc(row.category)}" title="${esc(title)}">${esc(text)}</span>`;
}
