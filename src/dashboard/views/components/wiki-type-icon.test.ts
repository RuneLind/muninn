import { describe, expect, test } from "bun:test";
import { railTypeIconHtml } from "./wiki-type-icon.ts";

describe("railTypeIconHtml", () => {

  test("a custom ontology type falls back to the generic page icon, escaped", () => {
    const custom = railTypeIconHtml('decision"<x>&R');
    expect(custom).toContain("<title>decision&quot;&lt;x&gt;&amp;R</title>");
    expect(custom).not.toContain("<x>");
    // Same drawing as any other unknown type: the generic page.
    expect(custom.split("</title>")[1]).toBe(railTypeIconHtml("other-type").split("</title>")[1]);
  });
});
