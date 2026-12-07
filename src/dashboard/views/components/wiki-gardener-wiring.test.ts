import { test, expect, describe } from "bun:test";
import { wiringHtml, type WiringPreview } from "./wiki-gardener-wiring.ts";

const model = (over: Partial<WiringPreview> = {}): WiringPreview => ({
  indexLine: "- [[Code Mode]] — MCP code exec pattern",
  indexSkip: null,
  seeAlso: ["RAG", "Model Context Protocol"],
  legacyNoRelated: false,
  ...over,
});

describe("wiringHtml", () => {

  test("escapes titles", () => {
    const html = wiringHtml(model({ seeAlso: ["<script>"] }));
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });
});
