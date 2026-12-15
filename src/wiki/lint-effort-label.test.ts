/** Lint check 25b `effort-label` (effort-names P2): an `effort_label:` no effort reads. */
import { describe, expect, test } from "bun:test";

import { checkEffortLabels, LINT_CHECKS } from "./lint.ts";

const page = (relPath: string, over: { effort?: string; effortLabel?: string; status_date?: string } = {}) => ({ relPath, ...over });

describe("checkEffortLabels", () => {
  test("is a listed check", () => {
    expect(LINT_CHECKS).toContain("effort-label");
  });

  test("a second label on one effort is reported on the page the head helper did not pick", () => {
    const pages = [
      page("plans/old.mdx", { effort: "alpha", effortLabel: "Old", status_date: "2026-10-01" }),
      page("plans/new.mdx", { effort: "alpha", effortLabel: "New", status_date: "2026-10-05" }),
      page("plans/other.mdx", { effort: "beta", effortLabel: "Beta" }),
    ];
    const out = checkEffortLabels(pages, null);
    expect(out.map((f) => [f.check, f.relPath])).toEqual([["effort-label", "plans/old.mdx"]]);
    expect(out[0]!.message).toContain("plans/new.mdx");
  });

  test("a label on a page with no valid effort: is reported", () => {
    const out = checkEffortLabels([page("a.mdx", { effortLabel: "Lost" }), page("b.mdx", { effort: "Not Valid", effortLabel: "Bad" })], null);
    expect(out.map((f) => f.relPath)).toEqual(["a.mdx", "b.mdx"]);
    expect(out[0]!.message).toContain("no valid effort:");
  });

  test("a label that moved with its page is reported, and does not count as the destination's second label", () => {
    const map = { efforts: [{ id: "alpha", name: "Alpha work", authoredHead: "plans/a.mdx" }, { id: "beta", name: "Beta" }] };
    const pages = [page("Plans/A.mdx", { effort: "beta", effortLabel: "Alpha work" }), page("plans/b.mdx", { effort: "beta", effortLabel: "Beta work" })];
    const out = checkEffortLabels(pages, map);
    expect(out).toHaveLength(1);
    expect(out[0]!.relPath).toBe("Plans/A.mdx");
    expect(out[0]!.message).toContain('moved with this page from effort "alpha" (Alpha work)');
  });

  test("one label per effort, on its own page: silent", () => {
    const map = { efforts: [{ id: "alpha", name: "Alpha work", authoredHead: "plans/a.mdx" }] };
    expect(checkEffortLabels([page("plans/a.mdx", { effort: "alpha", effortLabel: "Alpha work" }), page("plans/c.mdx", { effort: "alpha" })], map)).toEqual([]);
  });
});
