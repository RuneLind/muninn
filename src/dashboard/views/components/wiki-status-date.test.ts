import { describe, expect, test } from "bun:test";
import { judgeStatusDate, readStatusDateInputs, type StatusDateNotChecked } from "../../../wiki/status-date-check.ts";
import { claimCheckUrl, makeStatusDateLoader, statusDateLine, statusDatePillHtml, type StatusDateView } from "./wiki-status-date.ts";

/**
 * The status date line in the article head (first-screen-claims P3). The
 * hand-written answers are the shapes `judgeStatusDate` returns
 * (`src/wiki/status-date-check.ts`); the last describe feeds the line that
 * function's own verdicts, and its reason table fails to compile when the
 * server gains a reason this file has not decided.
 */
const newest = { pr: "RuneLind/muninn#802", repo: "RuneLind/muninn", n: 802, mergedAt: "2026-11-04T09:12:00Z", mergedDay: "2026-11-04" };
const late: StatusDateView = { verdict: "late", statusDate: "2026-11-03", newest };
const clear: StatusDateView = { verdict: "clear", statusDate: "2026-11-04", newest };

describe("the line in the pill slot", () => {
  test("one span with its tone, its text and the two dates on hover, escaped", () => {
    expect(statusDatePillHtml(late)).toBe(
      `<span class="wiki-status-date late" data-status-date="late" title="status_date 2026-11-03 is older than a merge among the page&#39;s prs: RuneLind/muninn#802, merged 2026-11-04. The check compares these two dates and reads no status line.">⚠ status older than a merged PR (muninn#802, 04.11)</span>`,
    );
    const hostile = statusDatePillHtml({ verdict: "notChecked", reason: "unreadable-prs", unreadable: ['"><img src=x>'] });
    expect(hostile).not.toContain("<img");
    expect(hostile).toContain("&lt;img");
    expect(statusDatePillHtml({ ...late, newest: { ...newest, repo: "a/<b>" } })).toContain("&lt;b&gt;#802");
  });
});
