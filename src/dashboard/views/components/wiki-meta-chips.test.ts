import { describe, expect, test } from "bun:test";
import { metaChipsHtml } from "./wiki-meta-chips.ts";
import { folderTypeOf, type WikiListing } from "./wiki-filter.ts";

const MIMIR = { projects: "subsystem", plans: "plan", archive: "report" };
const page = (over: Partial<WikiListing>): WikiListing =>
  ({ name: "x", relPath: "plans/x.mdx", title: "X", type: "plan", domain: "ai", tags: [], ...over }) as WikiListing;

describe("folderTypeOf: the store's folder typing rule", () => {
  test("the wiki's typeMap, then the standard folders, else none", () => {
    expect(folderTypeOf("plans/a.mdx", MIMIR)).toBe("plan");
    expect(folderTypeOf("archive/muninn/a.mdx", MIMIR)).toBe("report");
    expect(folderTypeOf("life/plans/a.md", MIMIR)).toBe("plan");
    expect(folderTypeOf("concepts/a.md", {})).toBe("concept");
    expect(folderTypeOf("notes/a.md", MIMIR)).toBeNull();
    expect(folderTypeOf("a.md", MIMIR)).toBeNull();
  });
  test("own keys only: a folder named after a prototype member has no type", () => {
    expect(folderTypeOf("constructor/a.md", {})).toBeNull();
    expect(folderTypeOf("toString/a.md", MIMIR)).toBeNull();
  });
});

describe("metaChipsHtml (D10): the chips row says only what no other line says", () => {
  test("PLAN under plans/ has no badge; the status chip is gone; a tag equal to the type goes", () => {
    const html = metaChipsHtml(page({ plan_status: "blocked", tags: ["plan", "rag", "Plan"] } as Partial<WikiListing>), MIMIR);
    expect(html).not.toContain("wiki-badge");
    expect(html).not.toContain("wiki-status");
    expect(html).toBe('<span class="wiki-tag">rag</span>');
  });
  test("a type the folder does not give keeps its badge", () => {
    expect(metaChipsHtml(page({ relPath: "projects/x.md", type: "plan" }), MIMIR)).toContain('<span class="wiki-badge badge-plan">plan</span>');
    expect(metaChipsHtml(page({ relPath: "plans/x.md" }), {})).toContain("wiki-badge badge-plan");
  });
  test("life and the follow-up flag stay", () => {
    const html = metaChipsHtml(page({ domain: "life", followups: "open" } as Partial<WikiListing>), MIMIR);
    expect(html).toContain("badge-life");
    expect(html).toContain("wiki-followup-flag");
  });
  test("escaped", () => {
    expect(metaChipsHtml(page({ relPath: "x/y.md", type: '"><b>', tags: ["<i>"] }), MIMIR)).not.toMatch(/<b>|<i>/);
  });
});
