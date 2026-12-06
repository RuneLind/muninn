import { describe, expect, test } from "bun:test";
import { metaChipsHtml } from "./wiki-meta-chips.ts";
import { folderTypeOf, type WikiListing } from "./wiki-filter.ts";

const MIMIR = { projects: "subsystem", plans: "plan", archive: "report" };
const page = (over: Partial<WikiListing>): WikiListing =>
  ({ name: "x", relPath: "plans/x.mdx", title: "X", type: "plan", domain: "ai", tags: [], ...over }) as WikiListing;

describe("folderTypeOf: the store's folder typing rule", () => {
  test("own keys only: a folder named after a prototype member has no type", () => {
    expect(folderTypeOf("constructor/a.md", {})).toBeNull();
    expect(folderTypeOf("toString/a.md", MIMIR)).toBeNull();
  });
});

describe("metaChipsHtml (D10): the chips row says only what no other line says", () => {
  test("escaped", () => {
    expect(metaChipsHtml(page({ relPath: "x/y.md", type: '"><b>', tags: ["<i>"] }), MIMIR)).not.toMatch(/<b>|<i>/);
  });
});
