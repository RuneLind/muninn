import { describe, test, expect } from "bun:test";
import vm from "node:vm";
import { helpersClientScript } from "./helpers-client.ts";
import { extractToolInputLabel, deriveSpanLabelHtml, abbreviateCollection, sortCollectionsByPriority, summarizeSearchTrace, normalizeToolName, fmtCost } from "./helpers.ts";

describe("fmtCost", () => {

  test("non-finite values degrade to a dash, never $NaN/$Infinity", () => {
    expect(fmtCost(Number.NaN)).toBe("—");
    expect(fmtCost(Number.POSITIVE_INFINITY)).toBe("—");
  });

  test("normal costs round to 2 decimals", () => {
    expect(fmtCost(0.0234)).toBe("$0.02");
    expect(fmtCost(1.5)).toBe("$1.50");
  });
});

describe("extractToolInputLabel", () => {

  test("truncates at 140 characters", () => {
    const long = "a".repeat(160);
    const result = extractToolInputLabel({ query: long });
    expect(result).toBe("a".repeat(137) + "...");
    expect(result.length).toBe(140);
  });
});

describe("deriveSpanLabelHtml", () => {

  test("escapes HTML in collection names", () => {
    const out = deriveSpanLabelHtml({
      name: "knowledge-search_knowledge",
      attributes: { input: { collection: "<script>alert(1)</script>" } },
    });
    expect(out!.html).toContain("&lt;script&gt;");
    expect(out!.html).not.toContain("<script>alert");
  });
});

describe("normalizeToolName", () => {
  test("strips mcp__ prefix and converts last __ to dash", () => {
    expect(normalizeToolName("mcp__yggdrasil__symbol_context")).toBe("yggdrasil-symbol_context");
    expect(normalizeToolName("mcp__knowledge__get_graph_node")).toBe("knowledge-get_graph_node");
  });
});

test("a page script can write a textarea's text: the bundled helpers hold escTextarea", async () => {
  const page: Record<string, unknown> = {};
  vm.runInContext(await helpersClientScript(), vm.createContext(page));
  expect((page.escTextarea as (s: string) => string)("\n<b>")).toBe("\n\n&lt;b&gt;");
});
