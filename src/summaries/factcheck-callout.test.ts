import { describe, expect, test } from "bun:test";
import { Marked } from "marked";
import {
  dropFactcheckSentinelLines,
  factcheckCalloutScript,
  styleFactcheckCallouts,
} from "./factcheck-callout.ts";
import { buildSummaryFactcheckBlock, insertSummaryFactcheckBlock } from "./factcheck-block.ts";
import { renderExportMarkdown } from "./export.ts";

/** The article view's renderer: marked with raw HTML escaped. */
const pageMarked = new Marked({
  renderer: { html: (t) => t.raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;") },
});
const render = (md: string) => styleFactcheckCallouts(pageMarked.parse(dropFactcheckSentinelLines(md), { async: false }) as string);

const BODY = insertSummaryFactcheckBlock(
  "Summary.",
  buildSummaryFactcheckBlock("Lede.\n\n### ❌ Claim 1/1 — x\n\nSources: [a.org](https://a.org)", "2026-10-06"),
);

describe("the summary fact-check block, rendered", () => {

  test("a fenced example of the sentinels is shown as code", () => {
    const md = "```\n<!-- factcheck:start -->\n```";
    expect(dropFactcheckSentinelLines(md)).toBe(md);
  });

  test("the injected page copies run standalone and agree with the module", () => {
    const script = factcheckCalloutScript();
    // Inlined into a <script>: no literal comment opener.
    expect(script).not.toContain("<!--");
    const api = new Function(`${script}\nreturn { dropFactcheckSentinelLines, styleFactcheckCallouts };`)() as {
      dropFactcheckSentinelLines: typeof dropFactcheckSentinelLines;
      styleFactcheckCallouts: typeof styleFactcheckCallouts;
    };
    expect(api.dropFactcheckSentinelLines(BODY)).toBe(dropFactcheckSentinelLines(BODY));
    const html = pageMarked.parse(dropFactcheckSentinelLines(BODY), { async: false }) as string;
    expect(api.styleFactcheckCallouts(html)).toBe(styleFactcheckCallouts(html));
  });
});

describe("fix round 1", () => {
  test("a fence line with an info string does not close a fence (CommonMark)", () => {
    const md = "```\n```js\n<!-- factcheck:end -->\n```\nafter";
    expect(dropFactcheckSentinelLines(md)).toBe(md);
    const tilde = "~~~\n~~~ts\n<!-- factcheck:start -->\n~~~";
    expect(dropFactcheckSentinelLines(tilde)).toBe(tilde);
  });

  test("a closing fence may carry trailing spaces", () => {
    expect(dropFactcheckSentinelLines("```\ncode\n```   \n<!-- factcheck:end -->\nx")).toBe("```\ncode\n```   \nx");
  });

  test("the /search page and the /summaries similar list run chunk text through it", async () => {
    const { searchResultsScript } = await import("../dashboard/views/components/search-results.ts");
    const script = searchResultsScript();
    expect(script).toContain("var plainFactcheckText = function");
    expect(script).toContain("plainFactcheckText(stripBreadcrumb(c.content))");
    expect(script).toContain("plainFactcheckText(stripBreadcrumb(chunks[0].content))");
  });
});
