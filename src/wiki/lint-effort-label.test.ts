/** Lint check 25b `effort-label` (effort-names P2): an `effort_label:` to look at (a second label, no effort:, or another effort's name). */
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

  test("a label equal to another effort's name in the map is reported, and still names its own effort", () => {
    const map = { efforts: [{ id: "alpha", name: "Alpha work" }, { id: "beta", name: "Beta" }] };
    const pages = [page("plans/a.mdx", { effort: "beta", effortLabel: "alpha  WORK", status_date: "2026-10-05" }), page("plans/b.mdx", { effort: "beta", effortLabel: "Beta work", status_date: "2026-10-01" })];
    const out = checkEffortLabels(pages, map);
    expect(out.map((f) => f.relPath)).toEqual(["plans/a.mdx", "plans/b.mdx"]);
    expect(out[0]!.message).toContain('names effort "beta" but equals effort "alpha"\'s name');
    // The run does not rename alpha by itself (the model keeps a name it saw), so the message names the remedy.
    expect(out[0]!.message).not.toContain("goes back");
    const msg = out[0]!.message;
    // The remedy holds whether or not the page moved, so it comes before the move clause.
    expect(msg).toContain("give one of them another effort_label:");
    expect(msg).toContain('If this page moved from "alpha", the run keeps that name for "alpha" too');
    expect(msg.indexOf("give one of them")).toBeLessThan(msg.indexOf("If this page moved"));
    // The moved label is beta's head: plans/b.mdx is the ignored second label.
    expect(out[1]!.message).toContain("the name comes from plans/a.mdx");
  });

  test("a label equal to its own effort's name, or with no map: silent", () => {
    const map = { efforts: [{ id: "alpha", name: "Alpha work" }] };
    expect(checkEffortLabels([page("plans/a.mdx", { effort: "alpha", effortLabel: "Alpha work" })], map)).toEqual([]);
    expect(checkEffortLabels([page("plans/a.mdx", { effort: "beta", effortLabel: "Alpha work" })], null)).toEqual([]);
  });

  test("one label per effort, on its own page: silent", () => {
    const map = { efforts: [{ id: "alpha", name: "Alpha work" }] };
    expect(checkEffortLabels([page("plans/a.mdx", { effort: "alpha", effortLabel: "Alpha work" }), page("plans/c.mdx", { effort: "alpha" })], map)).toEqual([]);
  });
});
